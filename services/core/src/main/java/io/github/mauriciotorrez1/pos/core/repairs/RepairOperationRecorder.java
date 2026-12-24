package io.github.mauriciotorrez1.pos.core.repairs;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the repair orders the registers receive and the changes of their state (F2-17, F2-19, ADR 0132). The schema
 * already checked the shape. An order or a change that the core already has, by its own id, is skipped, so a register that
 * resends it with another opId does not repeat it. A change whose starting state is not the stored one, or that the state
 * machine does not allow, goes to quarantine and is logged.
 */
@Component
class RepairOperationRecorder implements OperationRecorder {

    static final String REPAIR_ORDER_RECEIVED = "repair_order.received";
    static final String REPAIR_ORDER_STATUS_CHANGED = "repair_order.status_changed";

    private static final Logger LOG = LoggerFactory.getLogger(RepairOperationRecorder.class);

    private static final String INSERT_ORDER = """
            INSERT INTO repair_order (id, op_id, register_id, folio, customer_id, customer_name, customer_phone, device, serial_number,
                accessories, reported_fault, condition, estimate_cents, deposit_cents, cash_movement_id, received_by, received_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, id) DO NOTHING
            """;
    private static final String FOLIO_OWNER = "SELECT id FROM repair_order WHERE folio = ?";
    private static final String ORDER_EXISTS = "SELECT count(*) FROM repair_order WHERE id = ?";
    private static final String CHANGE_EXISTS = "SELECT count(*) FROM repair_status_change WHERE id = ?";
    // A lock of the transaction per order queues two changes of the same order, so both never read the same last step. It is
    // an advisory lock because SELECT ... FOR UPDATE needs the UPDATE privilege that pos_app does not have on these tables.
    private static final String LOCK_ORDER = "SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))";
    private static final String LAST_CHANGE = """
            SELECT step, to_status FROM repair_status_change WHERE order_id = ? ORDER BY step DESC LIMIT 1
            """;
    private static final String INSERT_CHANGE = """
            INSERT INTO repair_status_change (id, op_id, register_id, order_id, step, from_status, to_status, estimate_cents, note,
                cash_movement_id, changed_by, authorized_by, changed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;

    private final JdbcTemplate jdbc;

    RepairOperationRecorder(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> types() {
        return Set.of(REPAIR_ORDER_RECEIVED, REPAIR_ORDER_STATUS_CHANGED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        if (REPAIR_ORDER_RECEIVED.equals(operation.type())) {
            recordOrder(operation);
        } else {
            recordChange(operation);
        }
    }

    private void recordOrder(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID orderId = Payload.uuid(payload, "orderId");
        String folio = Payload.text(payload, "folio");
        List<UUID> owners = jdbc.queryForList(FOLIO_OWNER, UUID.class, folio);
        if (!owners.isEmpty() && !owners.contains(orderId)) {
            // Two registers whose codes end the same would give the same folio (ADR 0126); the owner must see it.
            throw rejected("The folio " + folio + " already belongs to another repair order");
        }
        long depositCents = Payload.number(payload, "depositCents");
        Long estimateCents = nullableNumber(payload, "estimateCents");
        if (estimateCents != null && depositCents > estimateCents) {
            throw rejected("The deposit of " + folio + " is above its estimate");
        }
        jdbc.update(INSERT_ORDER, orderId, operation.opId(), operation.registerId(), folio, Payload.nullableUuid(payload, "customerId"),
                Payload.text(payload, "customerName"), Payload.text(payload, "customerPhone"), Payload.text(payload, "device"),
                Payload.nullableText(payload, "serialNumber"), Payload.nullableText(payload, "accessories"),
                Payload.text(payload, "reportedFault"), Payload.nullableText(payload, "condition"), estimateCents, depositCents,
                Payload.nullableUuid(payload, "cashMovementId"), Payload.uuid(payload, "receivedBy"),
                Payload.moment(payload, "receivedAt"));
    }

    private void recordChange(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID changeId = Payload.uuid(payload, "changeId");
        if (count(CHANGE_EXISTS, changeId) > 0) {
            return;
        }
        UUID orderId = Payload.uuid(payload, "orderId");
        if (count(ORDER_EXISTS, orderId) == 0) {
            throw rejected("The change is for a repair order the core does not have");
        }
        jdbc.query(LOCK_ORDER, row -> { }, orderId.toString());
        RepairStatus from = status(Payload.text(payload, "fromStatus"));
        RepairStatus to = status(Payload.text(payload, "toStatus"));
        List<StoredStep> last = jdbc.query(LAST_CHANGE, (row, index) -> new StoredStep(row.getInt("step"), row.getString("to_status")), orderId);
        int nextStep = last.isEmpty() ? 1 : last.getFirst().step() + 1;
        RepairStatus current = last.isEmpty() ? RepairStatus.RECEIVED : status(last.getFirst().toStatus());
        if (from != current) {
            throw rejected("The repair order is " + current.code() + ", not " + from.code());
        }
        if (!current.canMoveTo(to)) {
            throw rejected("A repair order can not go from " + current.code() + " to " + to.code());
        }
        jdbc.update(INSERT_CHANGE, changeId, operation.opId(), operation.registerId(), orderId, nextStep, from.code(), to.code(),
                nullableNumber(payload, "estimateCents"), Payload.nullableText(payload, "note"), Payload.nullableUuid(payload, "cashMovementId"),
                Payload.uuid(payload, "changedBy"), Payload.nullableUuid(payload, "authorizedBy"), Payload.moment(payload, "changedAt"));
    }

    private static RepairStatus status(String code) {
        return RepairStatus.fromCode(code).orElseThrow(() -> rejected("Unknown repair state " + code));
    }

    private static OperationRejectedException rejected(String reason) {
        LOG.warn("Repair operation rejected: {}", reason);
        return new OperationRejectedException(reason);
    }

    private int count(String sql, UUID id) {
        Integer found = jdbc.queryForObject(sql, Integer.class, id);
        return found == null ? 0 : found;
    }

    private static Long nullableNumber(JsonNode payload, String field) {
        JsonNode value = payload.get(field);
        return value == null || value.isNull() ? null : Payload.number(payload, field);
    }

    private record StoredStep(int step, String toStatus) {
    }
}
