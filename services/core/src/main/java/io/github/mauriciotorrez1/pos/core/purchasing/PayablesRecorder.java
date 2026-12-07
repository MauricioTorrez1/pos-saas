package io.github.mauriciotorrez1.pos.core.purchasing;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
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
 * Stores the accounts payable to suppliers (F2-14, ADR 0092): what each receipt leaves owed, and the payments against it.
 * A payable needs its receipt, and a payment needs its payable and is never above its balance; anything else is out of
 * order or tampered with, so it goes to quarantine instead of guessing.
 */
@Component
class PayablesRecorder implements OperationRecorder {

    static final String SUPPLIER_PAYABLE_OPENED = "supplier_payable.opened";
    static final String SUPPLIER_PAYMENT_RECORDED = "supplier_payment.recorded";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    PayablesRecorder(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    @Override
    public Set<String> types() {
        return Set.of(SUPPLIER_PAYABLE_OPENED, SUPPLIER_PAYMENT_RECORDED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        if (SUPPLIER_PAYABLE_OPENED.equals(operation.type())) {
            openPayable(operation);
        } else {
            recordPayment(operation);
        }
    }

    private void openPayable(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID receiptId = Payload.uuid(payload, "receiptId");
        UUID supplierId = Payload.uuid(payload, "supplierId");
        List<UUID> receiptSupplier = jdbc.queryForList("SELECT supplier_id FROM purchase_receipt WHERE id = ?", UUID.class, receiptId);
        if (receiptSupplier.isEmpty()) {
            throw new OperationRejectedException("The receipt " + receiptId + " is not known yet");
        }
        if (!receiptSupplier.getFirst().equals(supplierId)) {
            throw new OperationRejectedException("The payable names another supplier than its receipt");
        }
        Integer existing = jdbc.queryForObject("SELECT count(*) FROM supplier_payable WHERE receipt_id = ?", Integer.class, receiptId);
        if (existing != null && existing > 0) {
            throw new OperationRejectedException("The receipt already has its payable");
        }
        LocalDate receivedDay = LocalDate.parse(Payload.text(payload, "receivedDay"));
        LocalDate dueDay = LocalDate.parse(Payload.text(payload, "dueDay"));
        if (dueDay.isBefore(receivedDay)) {
            throw new OperationRejectedException("A payable cannot be due before the goods arrived");
        }
        jdbc.update("""
                INSERT INTO supplier_payable (receipt_id, op_id, supplier_id, amount_cents, received_day, due_day)
                VALUES (?, ?, ?, ?, ?, ?)
                """, receiptId, operation.opId(), supplierId, Payload.number(payload, "amountCents"), receivedDay, dueDay);
    }

    private void recordPayment(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID paymentId = Payload.uuid(payload, "paymentId");
        UUID receiptId = Payload.uuid(payload, "receiptId");
        long amountCents = Payload.number(payload, "amountCents");
        List<Map<String, Object>> payable = jdbc.queryForList("""
                SELECT supplier_id, amount_cents - coalesce((SELECT sum(amount_cents) FROM supplier_payment WHERE receipt_id = ?), 0) AS balance
                FROM supplier_payable WHERE receipt_id = ?
                """, receiptId, receiptId);
        if (payable.isEmpty()) {
            throw new OperationRejectedException("The payable of the receipt " + receiptId + " is not known yet");
        }
        UUID supplierId = Payload.uuid(payload, "supplierId");
        if (!supplierId.equals(payable.getFirst().get("supplier_id"))) {
            throw new OperationRejectedException("The payment names another supplier than its payable");
        }
        long balance = ((Number) payable.getFirst().get("balance")).longValue();
        if (amountCents > balance) {
            throw new OperationRejectedException("The payment of " + amountCents + " cents is above the balance of " + balance);
        }
        Integer existing = jdbc.queryForObject("SELECT count(*) FROM supplier_payment WHERE id = ?", Integer.class, paymentId);
        if (existing != null && existing > 0) {
            throw new OperationRejectedException("The payment was already recorded by another operation");
        }
        String method = Payload.text(payload, "method");
        UUID paidBy = Payload.uuid(payload, "paidBy");
        UUID authorizedBy = Payload.uuid(payload, "authorizedBy");
        jdbc.update("""
                INSERT INTO supplier_payment (id, op_id, register_id, receipt_id, supplier_id, amount_cents, method, reference,
                                              cash_movement_id, paid_by, authorized_by, paid_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                paymentId, operation.opId(), operation.registerId(), receiptId, supplierId, amountCents, method,
                Payload.nullableText(payload, "reference"), Payload.nullableUuid(payload, "cashMovementId"), paidBy, authorizedBy,
                Payload.moment(payload, "paidAt"));
        ObjectNode value = JSON.createObjectNode();
        value.put("paymentId", paymentId.toString());
        value.put("amountCents", amountCents);
        value.put("method", method);
        value.put("balanceCents", balance - amountCents);
        value.put("authorizedBy", authorizedBy.toString());
        auditLog.record(new AuditEntry(paidBy, "supplier_payment.record", "purchase_receipt", receiptId, null, value.toString()));
    }
}
