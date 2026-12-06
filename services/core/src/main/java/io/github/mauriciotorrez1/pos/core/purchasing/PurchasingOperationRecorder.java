package io.github.mauriciotorrez1.pos.core.purchasing;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Stores what the register uploads about purchasing (F2-11, F2-12, ADR 0059 and ADR 0089): a supplier, the codes it gives
 * to a product, an order it sent and the reorder levels of a product. Each one is audited in the same transaction, and a
 * supplier is announced to every register through the feed of changes.
 */
@Component
class PurchasingOperationRecorder implements OperationRecorder {

    static final String SUPPLIER_UPSERTED = "supplier.upserted";
    static final String SUPPLIER_PRODUCT_UPSERTED = "supplier_product.upserted";
    static final String PURCHASE_ORDER_SENT = "purchase_order.sent";
    static final String REORDER_LEVEL_SET = "reorder_level.set";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final ChangePublisher feed;

    PurchasingOperationRecorder(JdbcTemplate jdbc, AuditLog auditLog, ChangePublisher feed) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.feed = feed;
    }

    @Override
    public Set<String> types() {
        return Set.of(SUPPLIER_UPSERTED, SUPPLIER_PRODUCT_UPSERTED, PURCHASE_ORDER_SENT, REORDER_LEVEL_SET);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        switch (operation.type()) {
            case SUPPLIER_UPSERTED -> recordSupplier(operation.payload());
            case SUPPLIER_PRODUCT_UPSERTED -> recordCodes(operation.payload());
            case PURCHASE_ORDER_SENT -> recordOrder(operation);
            case REORDER_LEVEL_SET -> recordLevels(operation.payload());
            default -> throw new IllegalArgumentException("Not a purchasing operation: " + operation.type());
        }
    }

    /**
     * Keeps the supplier when its revision is newer than the stored one. An older copy changes nothing and is still
     * accepted, because the register already moved on. A name another supplier of the business has is a business rule
     * the register checks too, so a clash goes to quarantine for the owner to look at.
     */
    private void recordSupplier(JsonNode payload) {
        UUID supplierId = Payload.uuid(payload, "supplierId");
        String name = Payload.text(payload, "name").strip();
        long revision = Payload.number(payload, "revision");
        int paymentTermsDays = payload.has("paymentTermsDays") ? (int) Payload.number(payload, "paymentTermsDays") : 0;
        Integer leadTimeDays = payload.hasNonNull("leadTimeDays") ? (int) Payload.number(payload, "leadTimeDays") : null;
        UUID savedBy = Payload.uuid(payload, "savedBy");
        UUID authorizedBy = Payload.uuid(payload, "authorizedBy");

        List<UUID> sameName = jdbc.queryForList("SELECT id FROM supplier WHERE lower(name) = lower(?) AND id <> ?", UUID.class, name, supplierId);
        if (!sameName.isEmpty()) {
            throw new OperationRejectedException("Another supplier of the business is already called " + name);
        }
        int written = jdbc.update("""
                INSERT INTO supplier (id, name, contact, notes, is_active, payment_terms_days, lead_time_days, revision, saved_by, authorized_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, id) DO UPDATE SET name = excluded.name, contact = excluded.contact, notes = excluded.notes,
                    is_active = excluded.is_active, payment_terms_days = excluded.payment_terms_days,
                    lead_time_days = excluded.lead_time_days, revision = excluded.revision, saved_by = excluded.saved_by,
                    authorized_by = excluded.authorized_by, updated_at = now()
                WHERE supplier.revision < excluded.revision
                """,
                supplierId, name, Payload.nullableText(payload, "contact"), Payload.nullableText(payload, "notes"),
                payload.get("isActive").booleanValue(), paymentTermsDays, leadTimeDays, revision, savedBy, authorizedBy);
        if (written == 0) {
            return;
        }
        ObjectNode state = JSON.createObjectNode();
        state.put("name", name);
        putNullable(state, "contact", Payload.nullableText(payload, "contact"));
        putNullable(state, "notes", Payload.nullableText(payload, "notes"));
        state.put("isActive", payload.get("isActive").booleanValue());
        state.put("paymentTermsDays", paymentTermsDays);
        if (leadTimeDays == null) {
            state.putNull("leadTimeDays");
        } else {
            state.put("leadTimeDays", leadTimeDays);
        }
        state.put("revision", revision);
        auditLog.record(new AuditEntry(savedBy, "supplier.upsert", "supplier", supplierId, null, withApprover(state, authorizedBy)));
        feed.publish(ChangePublisher.SUPPLIER, supplierId, state);
    }

    /** Replaces the codes a supplier gives to a product; an empty list removes them. */
    private void recordCodes(JsonNode payload) {
        UUID supplierId = Payload.uuid(payload, "supplierId");
        UUID productId = Payload.uuid(payload, "productId");
        requireSupplier(supplierId);
        jdbc.update("DELETE FROM supplier_product_code WHERE supplier_id = ? AND product_id = ?", supplierId, productId);
        for (JsonNode code : payload.get("codes")) {
            jdbc.update("""
                    INSERT INTO supplier_product_code (supplier_id, product_id, supplier_code, list_cost_e6, purchase_unit)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT DO NOTHING
                    """,
                    supplierId, productId, Payload.text(code, "supplierCode"), nullableNumber(code, "listCostE6"),
                    Payload.nullableText(code, "purchaseUnit"));
        }
        ObjectNode value = JSON.createObjectNode();
        value.put("productId", productId.toString());
        value.set("codes", payload.get("codes"));
        auditLog.record(new AuditEntry(Payload.uuid(payload, "savedBy"), "supplier_codes.set", "supplier", supplierId, null,
                withApprover(value, Payload.uuid(payload, "authorizedBy"))));
    }

    /** Stores a sent order with its lines, once. */
    private void recordOrder(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID orderId = Payload.uuid(payload, "orderId");
        UUID supplierId = Payload.uuid(payload, "supplierId");
        requireSupplier(supplierId);
        Integer existing = jdbc.queryForObject("SELECT count(*) FROM purchase_order WHERE id = ?", Integer.class, orderId);
        if (existing != null && existing > 0) {
            throw new OperationRejectedException("The order was already recorded by another operation");
        }
        long total = 0;
        for (JsonNode line : payload.get("lines")) {
            total += line.hasNonNull("lineTotalCents") ? line.get("lineTotalCents").longValue() : 0;
        }
        if (total != Payload.number(payload, "totalCents")) {
            throw new OperationRejectedException("The total of the order is not the sum of its lines");
        }
        UUID sentBy = Payload.uuid(payload, "sentBy");
        jdbc.update("""
                INSERT INTO purchase_order (id, op_id, register_id, folio, supplier_id, supplier_name, notes, total_cents, sent_by,
                                            authorized_by, sent_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                orderId, operation.opId(), operation.registerId(), Payload.number(payload, "folio"), supplierId,
                Payload.text(payload, "supplierName"), Payload.nullableText(payload, "notes"), total, sentBy,
                Payload.uuid(payload, "authorizedBy"), Payload.at(operation.occurredAt()));
        for (JsonNode line : payload.get("lines")) {
            jdbc.update("""
                    INSERT INTO purchase_order_line (order_id, line_number, product_id, description, supplier_code, barcode, unit,
                                                     quantity_milli, unit_cost_e6, line_total_cents)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    orderId, Payload.number(line, "lineNumber"), Payload.uuid(line, "productId"), Payload.text(line, "description"),
                    Payload.nullableText(line, "supplierCode"), Payload.nullableText(line, "barcode"), Payload.text(line, "unit"),
                    Payload.number(line, "quantityMilli"), nullableNumber(line, "unitCostE6"), nullableNumber(line, "lineTotalCents"));
        }
        ObjectNode value = JSON.createObjectNode();
        value.put("folio", Payload.number(payload, "folio"));
        value.put("supplierId", supplierId.toString());
        value.put("lines", payload.get("lines").size());
        value.put("totalCents", total);
        auditLog.record(new AuditEntry(sentBy, "purchase_order.send", "purchase_order", orderId, null,
                withApprover(value, Payload.uuid(payload, "authorizedBy"))));
    }

    /** Sets or removes the reorder levels of a product, checking their order again. */
    private void recordLevels(JsonNode payload) {
        UUID productId = Payload.uuid(payload, "productId");
        Long minimum = nullableNumber(payload, "minimumMilli");
        Long reorderPoint = nullableNumber(payload, "reorderPointMilli");
        Long maximum = nullableNumber(payload, "maximumMilli");
        UUID savedBy = Payload.uuid(payload, "savedBy");
        if (minimum == null) {
            jdbc.update("DELETE FROM product_reorder_level WHERE product_id = ?", productId);
        } else {
            long threshold = reorderPoint == null ? minimum : reorderPoint;
            if (threshold < minimum || (maximum != null && maximum <= threshold)) {
                throw new OperationRejectedException("The reorder levels must go minimum <= reorder point < maximum");
            }
            jdbc.update("""
                    INSERT INTO product_reorder_level (product_id, minimum_milli, reorder_point_milli, maximum_milli, saved_by, authorized_by)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT (tenant_id, product_id) DO UPDATE SET minimum_milli = excluded.minimum_milli,
                        reorder_point_milli = excluded.reorder_point_milli, maximum_milli = excluded.maximum_milli,
                        saved_by = excluded.saved_by, authorized_by = excluded.authorized_by, updated_at = now()
                    """,
                    productId, minimum, reorderPoint, maximum, savedBy, Payload.uuid(payload, "authorizedBy"));
        }
        ObjectNode value = JSON.createObjectNode();
        putNullable(value, "minimumMilli", minimum);
        putNullable(value, "reorderPointMilli", reorderPoint);
        putNullable(value, "maximumMilli", maximum);
        auditLog.record(new AuditEntry(savedBy, "reorder_level.set", "product", productId, null,
                withApprover(value, Payload.uuid(payload, "authorizedBy"))));
    }

    /** The register sends a supplier before anything that points at it, so a missing one is out of order. */
    private void requireSupplier(UUID supplierId) {
        Integer found = jdbc.queryForObject("SELECT count(*) FROM supplier WHERE id = ?", Integer.class, supplierId);
        if (found == null || found == 0) {
            throw new OperationRejectedException("The supplier " + supplierId + " is not known yet");
        }
    }

    private static Long nullableNumber(JsonNode node, String field) {
        return node.hasNonNull(field) ? node.get(field).longValue() : null;
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static void putNullable(ObjectNode node, String field, Long value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }

    private static String withApprover(ObjectNode value, UUID authorizedBy) {
        ObjectNode copy = value.deepCopy();
        copy.put("authorizedBy", authorizedBy.toString());
        return copy.toString();
    }
}
