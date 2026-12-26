package io.github.mauriciotorrez1.pos.core.purchasing;

import io.github.mauriciotorrez1.pos.core.inventory.InventoryValuation;
import io.github.mauriciotorrez1.pos.core.inventory.StockReceipt;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.traceability.ControlledStock;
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
 * Stores the goods a register received against a sent order (F2-13, ADR 0090). The receipt and its lines are kept as a
 * document of purchasing, and each line enters the stock through the inventory module with its real cost, so the average
 * cost of the core follows. Nothing of another module's tables is touched here (ADR 0001).
 */
@Component
class PurchaseReceiptRecorder implements OperationRecorder {

    static final String PURCHASE_RECEIPT_RECORDED = "purchase_receipt.recorded";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final InventoryValuation inventory;
    private final ControlledStock controlledStock;

    PurchaseReceiptRecorder(JdbcTemplate jdbc, AuditLog auditLog, InventoryValuation inventory, ControlledStock controlledStock) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.inventory = inventory;
        this.controlledStock = controlledStock;
    }

    @Override
    public Set<String> types() {
        return Set.of(PURCHASE_RECEIPT_RECORDED);
    }

    /**
     * Stores the receipt once. The order must be known and each line must name one of its lines with the same product;
     * the total must be the sum of the lines. Any of those failing is out of order or tampered with, so it goes to
     * quarantine instead of guessing.
     */
    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID receiptId = Payload.uuid(payload, "receiptId");
        UUID orderId = Payload.uuid(payload, "orderId");
        Integer existing = jdbc.queryForObject("SELECT count(*) FROM purchase_receipt WHERE id = ?", Integer.class, receiptId);
        if (existing != null && existing > 0) {
            throw new OperationRejectedException("The receipt was already recorded by another operation");
        }
        List<UUID> supplier = jdbc.queryForList("SELECT supplier_id FROM purchase_order WHERE id = ?", UUID.class, orderId);
        if (supplier.isEmpty()) {
            throw new OperationRejectedException("The order " + orderId + " is not known yet");
        }
        long total = 0;
        for (JsonNode line : payload.get("lines")) {
            requireOrderLine(orderId, line);
            total += Payload.number(line, "lineTotalCents");
        }
        if (total != Payload.number(payload, "totalCents")) {
            throw new OperationRejectedException("The total of the receipt is not the sum of its lines");
        }
        UUID receivedBy = Payload.uuid(payload, "receivedBy");
        var receivedAt = Payload.moment(payload, "receivedAt");
        jdbc.update("""
                INSERT INTO purchase_receipt (id, op_id, register_id, folio, order_id, supplier_id, document_folio,
                                              document_subtotal_cents, total_cents, received_by, authorized_by, received_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                receiptId, operation.opId(), operation.registerId(), Payload.number(payload, "folio"), orderId, supplier.getFirst(),
                Payload.nullableText(payload, "documentFolio"), payload.hasNonNull("documentSubtotalCents") ? payload.get("documentSubtotalCents").longValue() : null,
                total, receivedBy, Payload.uuid(payload, "authorizedBy"), receivedAt);
        for (JsonNode line : payload.get("lines")) {
            UUID lineId = Payload.uuid(line, "lineId");
            UUID productId = Payload.uuid(line, "productId");
            long quantityMilli = Payload.number(line, "quantityMilli");
            long unitCostE6 = Payload.number(line, "unitCostE6");
            jdbc.update("""
                    INSERT INTO purchase_receipt_line (id, receipt_id, order_line_number, product_id, description, unit,
                                                       quantity_milli, unit_cost_e6, line_total_cents)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    lineId, receiptId, Payload.number(line, "orderLineNumber"), productId, Payload.text(line, "description"),
                    Payload.text(line, "unit"), quantityMilli, unitCostE6, Payload.number(line, "lineTotalCents"));
            inventory.recordReceipt(new StockReceipt(lineId, productId, StockReceipt.Source.PURCHASE, quantityMilli, unitCostE6,
                    receivedAt.toInstant(), receivedBy, operation.registerId()));
        }
        // The lots and serials that arrived, for the products followed by them (F4-16, F4-17, ADR 0148).
        controlledStock.recordReceipt(operation);
        ObjectNode value = JSON.createObjectNode();
        value.put("folio", Payload.number(payload, "folio"));
        value.put("orderId", orderId.toString());
        value.put("lines", payload.get("lines").size());
        value.put("totalCents", total);
        value.put("authorizedBy", Payload.uuid(payload, "authorizedBy").toString());
        auditLog.record(new AuditEntry(receivedBy, "purchase_receipt.record", "purchase_receipt", receiptId, null, value.toString()));
    }

    private void requireOrderLine(UUID orderId, JsonNode line) {
        Integer matches = jdbc.queryForObject(
                "SELECT count(*) FROM purchase_order_line WHERE order_id = ? AND line_number = ? AND product_id = ?", Integer.class,
                orderId, Payload.number(line, "orderLineNumber"), Payload.uuid(line, "productId"));
        if (matches == null || matches == 0) {
            throw new OperationRejectedException("Line " + Payload.number(line, "orderLineNumber") + " is not a line of the order with that product");
        }
    }
}
