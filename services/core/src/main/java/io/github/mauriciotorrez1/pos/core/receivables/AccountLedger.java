package io.github.mauriciotorrez1.pos.core.receivables;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The ledger of what customers owe (ADR 0094). It only appends: a charge for the part of a sale left on credit, a refund
 * when such a sale comes back, and a payment on account. Each entry is published to the registers, which add up the
 * same entries, so every register sees the balance that the core sees.
 *
 * <p>A sale that was already charged is never refused, because the sale ledger is immutable and the goods left the store.
 * When a charge leaves a customer above the limit (two registers offline, or an owner override) the audit log records
 * it and the aging report marks the account.
 */
@Service
public class AccountLedger {

    static final String CHARGE = "charge";
    static final String PAYMENT = "payment";
    static final String REFUND = "refund";

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final ChangePublisher feed;
    private final JsonMapper json;

    AccountLedger(JdbcTemplate jdbc, AuditLog auditLog, ChangePublisher feed, JsonMapper json) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.feed = feed;
        this.json = json;
    }

    /** A payment on account as a register recorded it. */
    record Payment(UUID id, UUID customerId, UUID cashSessionId, String method, long amountCents, String reference,
                   UUID recordedBy, Instant recordedAt) {
    }

    /**
     * Charges to the account of a customer the part of a sale paid with {@code account}.
     *
     * @param saleId      the sale
     * @param customerId  its customer; a sale on credit always names one
     * @param paymentId   the id of the payment part, which becomes the id of the charge
     * @param amountCents what was left on credit
     * @param occurredAt  when the sale was completed
     * @param cashierId   who sold it, for the audit entry of a charge above the limit; may be null
     * @throws AccountEntryException if the sale has no customer
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void chargeSale(UUID saleId, UUID customerId, UUID paymentId, long amountCents, Instant occurredAt, UUID cashierId) {
        if (customerId == null) {
            throw new AccountEntryException("A sale on credit needs its customer");
        }
        append(paymentId, customerId, CHARGE, amountCents, occurredAt, saleId, null, null, null, cashierId);
        warnAboveLimit(customerId, saleId, cashierId);
    }

    /**
     * Gives back to the account the part of a return refunded with {@code account}, so the customer owes less.
     *
     * @param saleId      the sale that came back
     * @param refundId    the id of the refund part, which becomes the id of the entry
     * @param amountCents what goes back to the account
     * @param occurredAt  when the return was recorded
     * @param requestedBy who recorded the return
     * @throws AccountEntryException if the sale has no customer
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void refundSale(UUID saleId, UUID refundId, long amountCents, Instant occurredAt, UUID requestedBy) {
        List<UUID> customer = jdbc.queryForList("SELECT customer_id FROM sale WHERE id = ? AND customer_id IS NOT NULL", UUID.class, saleId);
        if (customer.isEmpty()) {
            throw new AccountEntryException("A refund to an account needs a sale with its customer");
        }
        append(refundId, customer.getFirst(), REFUND, amountCents, occurredAt, saleId, null, null, null, requestedBy);
    }

    /**
     * Records a payment on account. It is stored even if it passes the balance the core sees, because the money was
     * received; the register already refused to take more than the balance it saw.
     *
     * @param payment the payment
     */
    @Transactional(propagation = Propagation.MANDATORY)
    void recordPayment(Payment payment) {
        append(payment.id(), payment.customerId(), PAYMENT, payment.amountCents(), payment.recordedAt(), null, payment.method(),
                payment.reference(), payment.cashSessionId(), payment.recordedBy());
    }

    /**
     * Reads what a customer owes now: charges less payments and refunds. It is negative when the customer paid ahead.
     *
     * @param customerId the customer
     * @return the balance, in cents
     */
    public long balanceOf(UUID customerId) {
        Long balance = jdbc.queryForObject("""
                SELECT coalesce(sum(CASE kind WHEN 'charge' THEN amount_cents ELSE -amount_cents END), 0)
                FROM account_entry WHERE customer_id = ?
                """, Long.class, customerId);
        return balance == null ? 0 : balance;
    }

    private void append(UUID id, UUID customerId, String kind, long amountCents, Instant occurredAt, UUID saleId, String method,
                        String reference, UUID cashSessionId, UUID recordedBy) {
        int inserted = jdbc.update("""
                INSERT INTO account_entry (id, customer_id, kind, amount_cents, occurred_at, sale_id, method, reference,
                                           cash_session_id, recorded_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, id) DO NOTHING
                """, id, customerId, kind, amountCents, Timestamp.from(occurredAt), saleId, method, reference, cashSessionId, recordedBy);
        if (inserted == 0) {
            return;
        }
        ObjectNode payload = json.createObjectNode();
        payload.put("customerId", customerId.toString());
        payload.put("kind", kind);
        payload.put("amountCents", amountCents);
        payload.put("occurredAt", occurredAt.toString());
        if (saleId == null) {
            payload.putNull("saleId");
        } else {
            payload.put("saleId", saleId.toString());
        }
        if (method == null) {
            payload.putNull("method");
        } else {
            payload.put("method", method);
        }
        feed.publish(ChangePublisher.ACCOUNT_ENTRY, id, payload);
    }

    private void warnAboveLimit(UUID customerId, UUID saleId, UUID cashierId) {
        List<Long> limit = jdbc.queryForList("SELECT credit_limit_cents FROM customer WHERE id = ?", Long.class, customerId);
        long balance = balanceOf(customerId);
        long limitCents = limit.isEmpty() ? 0 : limit.getFirst();
        if (balance > limitCents) {
            ObjectNode detail = json.createObjectNode();
            detail.put("saleId", saleId.toString());
            detail.put("balanceCents", balance);
            detail.put("limitCents", limitCents);
            auditLog.record(new AuditEntry(cashierId, "credit.over_limit", "customer", customerId, null, detail.toString()));
        }
    }
}
