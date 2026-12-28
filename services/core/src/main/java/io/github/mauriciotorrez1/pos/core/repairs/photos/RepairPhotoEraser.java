package io.github.mauriciotorrez1.pos.core.repairs.photos;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.events.CustomerErased;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Erases the photos of the repair orders of a customer who asked to erase their personal data (ADR 0167). First, in one
 * transaction, each order of the customer gets its row in {@code repair_photo_erasure} and its audit entry: from then on
 * nobody sees its photos and no new photo is kept. Then the files leave the bucket. Both steps can run again: a row that
 * exists is kept, and removing a file that is gone is fine, so the outbox may retry until the storage answers.
 */
@Service
class RepairPhotoEraser {

    private static final String LOCK_ORDER = "SELECT pg_advisory_xact_lock(hashtextextended(?::text, 1))";
    private static final String ORDERS_OF_CUSTOMER = "SELECT id FROM repair_order WHERE customer_id = ? ORDER BY id";
    private static final String PHOTO_COUNT = "SELECT count(*) FROM repair_photo WHERE order_id = ?";
    private static final String MARK_ORDER = """
            INSERT INTO repair_photo_erasure (order_id, customer_id, event_id, erased_by, photo_count)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
            """;
    private static final String KEYS_OF_CUSTOMER = """
            SELECT p.object_key FROM repair_photo p JOIN repair_photo_erasure e ON e.order_id = p.order_id
            WHERE e.customer_id = ? ORDER BY p.object_key
            """;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final PhotoStorage storage;

    RepairPhotoEraser(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, PhotoStorage storage) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.storage = storage;
    }

    /**
     * Erases the photos of every repair order of the customer, inside the business of the current transaction context.
     *
     * @param event the erasure of the customer
     * @return how many files were asked to leave the bucket
     * @throws PhotoStorageUnavailableException if the storage cannot remove them now; the rows stay and a retry finishes
     */
    int erase(CustomerErased event) {
        List<String> keys = transaction.execute(status -> markOrders(event));
        storage.delete(keys);
        return keys.size();
    }

    private List<String> markOrders(CustomerErased event) {
        for (UUID orderId : jdbc.queryForList(ORDERS_OF_CUSTOMER, UUID.class, event.customerId())) {
            // The same lock as an upload: a photo is either kept before the mark, and erased here, or refused after it.
            jdbc.queryForObject(LOCK_ORDER, Object.class, orderId.toString());
            Long photos = jdbc.queryForObject(PHOTO_COUNT, Long.class, orderId);
            int count = photos == null ? 0 : photos.intValue();
            if (jdbc.update(MARK_ORDER, orderId, event.customerId(), event.eventId(), event.erasedBy(), count) == 1) {
                auditLog.record(new AuditEntry(event.erasedBy(), "repair.photos.erased", "repair_order", orderId, null,
                        "{\"photos\":" + count + "}"));
            }
        }
        return jdbc.queryForList(KEYS_OF_CUSTOMER, String.class, event.customerId());
    }
}
