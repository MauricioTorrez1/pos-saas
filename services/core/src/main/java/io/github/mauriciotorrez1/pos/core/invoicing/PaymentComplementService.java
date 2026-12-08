package io.github.mauriciotorrez1.pos.core.invoicing;

import io.github.mauriciotorrez1.pos.core.invoicing.CfdiFailures.CfdiConflictException;
import io.github.mauriciotorrez1.pos.core.invoicing.CfdiFailures.CfdiNotFoundException;
import io.github.mauriciotorrez1.pos.core.invoicing.CfdiFailures.InvalidCfdiRequestException;
import io.github.mauriciotorrez1.pos.core.invoicing.CfdiFailures.ProviderNotDoneException;
import io.github.mauriciotorrez1.pos.core.invoicing.CfdiFailures.ProviderNotDoneException.Reason;
import io.github.mauriciotorrez1.pos.core.invoicing.PaymentComplementDraft.PaidTax;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * Registers the payments of an invoice paid later (PPD) and stamps the payment complement of each (RF-058, ADR 0095).
 * It follows the individual invoice (ADR 0050): the attempt is committed as {@code pending} before calling the
 * provider, no transaction stays open during the call, and a lost answer is looked up by our id before stamping
 * again. The payment id comes from the client, so sending the same payment twice never stamps two complements.
 *
 * <p>What is still owed is never stored: it is the invoice total minus the live payments (pending or stamped and not
 * cancelled). Each payment is checked against it under the invoicing lock, so two payments cannot both take the last
 * peso of the balance.
 */
@Service
public class PaymentComplementService {

    private static final Logger LOG = LoggerFactory.getLogger(PaymentComplementService.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();
    /** A payment may be registered a few minutes ahead, for clocks that do not agree exactly. */
    private static final Duration CLOCK_SKEW = Duration.ofMinutes(5);

    private static final String LIVE = "status IN ('pending', 'stamped') AND cancellation_status IS DISTINCT FROM 'accepted'";

    private final FiscalInvoicing provider;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final Clock clock;
    private final Duration attemptLease;

    PaymentComplementService(FiscalInvoicing provider, JdbcTemplate jdbc, TransactionTemplate transaction,
            AuditLog auditLog, Clock clock, @Value("${invoicing.attempt-lease:PT2M}") Duration attemptLease) {
        this.provider = provider;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.clock = clock;
        this.attemptLease = attemptLease;
    }

    /**
     * A payment of a PPD invoice as the panel shows it.
     *
     * @param id the payment id, which is also its idempotency key
     * @param invoiceId the PPD invoice it pays
     * @param folio ticket number of the sale of that invoice
     * @param installment SAT NumParcialidad
     * @param amountCents what it pays
     * @param previousBalanceCents what was owed before it
     * @param paymentForm SAT payment form
     * @param paidAt when the money was received
     * @param status {@code pending}, {@code stamped} or {@code failed}
     * @param fiscalUuid UUID of the complement once stamped
     * @param errorCode why the last attempt failed, or {@code null}
     * @param cancellationStatus where its cancellation stands, or {@code null}
     */
    public record PaymentView(UUID id, UUID invoiceId, long folio, int installment, long amountCents,
            long previousBalanceCents, String paymentForm, Instant paidAt, String status, UUID fiscalUuid,
            String errorCode, String cancellationStatus) {
    }

    /**
     * A payment to register.
     *
     * @param invoiceId the PPD invoice it pays
     * @param paymentId the client's UUIDv7 for this payment: sending it again returns the same complement
     * @param amountCents what was paid, in cents
     * @param paymentForm SAT payment form, such as {@code 01} cash or {@code 03} transfer; never {@code 99}
     * @param paidAt when the money was received; {@code null} means now
     * @param actorId the user who registers it
     */
    public record RegisterPaymentCommand(UUID invoiceId, UUID paymentId, long amountCents, String paymentForm,
            Instant paidAt, UUID actorId) {
    }

    /**
     * Lists the latest payments of the business, newest first.
     *
     * @return up to 50 payments
     */
    @Transactional(readOnly = true)
    public List<PaymentView> recent() {
        return jdbc.query(VIEW + " ORDER BY p.created_at DESC LIMIT 50", (rs, row) -> view(rs));
    }

    /**
     * Registers a payment and stamps its complement, or finishes an earlier attempt of the same payment.
     *
     * @param command the payment
     * @return the payment with its stamped complement
     * @throws CfdiNotFoundException if the business has no such invoice
     * @throws InvalidCfdiRequestException if the payment breaks a rule; its code says which
     * @throws CfdiConflictException if the invoice or the payment is in a state that does not allow it
     * @throws ProviderNotDoneException if the provider refused, is not configured or did not answer
     */
    public PaymentView register(RegisterPaymentCommand command) {
        validate(command);
        Claim claim = transaction.execute(status -> claim(command));
        if (claim.alreadyStamped()) {
            return find(claim.id());
        }
        if (claim.recover()) {
            Optional<PaymentView> recovered = recover(claim, command.actorId());
            if (recovered.isPresent()) {
                return recovered.get();
            }
        }
        return stamp(claim, command.actorId());
    }

    // --- validating and claiming ------------------------------------------------------------------------------

    private void validate(RegisterPaymentCommand command) {
        if (command.paymentId() == null || command.paymentId().version() != 7) {
            throw new InvalidCfdiRequestException("payment_id_required");
        }
        if (command.amountCents() <= 0) {
            throw new InvalidCfdiRequestException("amount_not_positive");
        }
        if (!FiscalDataValidator.isPaymentForm(command.paymentForm()) || "99".equals(command.paymentForm())) {
            throw new InvalidCfdiRequestException("payment_form_invalid");
        }
        if (command.paidAt() != null && command.paidAt().isAfter(clock.instant().plus(CLOCK_SKEW))) {
            throw new InvalidCfdiRequestException("paid_in_the_future");
        }
    }

    private record Claim(UUID id, UUID invoiceId, String customerId, String relatedUuid, int installment,
            long previousBalanceCents, long amountCents, String paymentForm, Instant paidAt, List<PaidTax> taxes,
            boolean recover, boolean alreadyStamped) {
    }

    private Claim claim(RegisterPaymentCommand command) {
        InvoicingLock.acquire(jdbc);
        Map<String, Object> invoice = payableInvoice(command.invoiceId());
        List<Map<String, Object>> existing = jdbc.queryForList("""
                SELECT invoice_id, amount_cents, payment_form, paid_at, status, error_code,
                       (attempt_started_at < now() - make_interval(secs => ?)) AS stale
                FROM invoice_payment WHERE id = ? FOR UPDATE
                """, attemptLease.toSeconds(), command.paymentId());
        if (!existing.isEmpty()) {
            return reclaim(command, invoice, existing.get(0));
        }
        long balance = balance(command.invoiceId(), invoice);
        if (command.amountCents() > balance) {
            throw new InvalidCfdiRequestException(balance == 0 ? "already_paid" : "exceeds_balance");
        }
        int installment = liveCount(command.invoiceId()) + 1;
        Instant paidAt = command.paidAt() == null ? clock.instant() : command.paidAt();
        jdbc.update("""
                INSERT INTO invoice_payment (id, invoice_id, installment, amount_cents, previous_balance_cents,
                                             payment_form, paid_at, status, requested_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                """, command.paymentId(), command.invoiceId(), installment, command.amountCents(), balance,
                command.paymentForm(), java.sql.Timestamp.from(paidAt), command.actorId());
        return claimOf(command.paymentId(), invoice, installment, balance, command.amountCents(), command.paymentForm(),
                paidAt, false);
    }

    /** The same payment sent again: the same complement, a retry of a failed one, or the recovery of a lost answer. */
    private Claim reclaim(RegisterPaymentCommand command, Map<String, Object> invoice, Map<String, Object> row) {
        if (!command.invoiceId().equals(row.get("invoice_id")) || command.amountCents() != ((Number) row.get("amount_cents")).longValue()) {
            throw new CfdiConflictException("payment_id_reused");
        }
        String state = (String) row.get("status");
        Instant paidAt = ((java.sql.Timestamp) row.get("paid_at")).toInstant();
        String paymentForm = (String) row.get("payment_form");
        if ("stamped".equals(state)) {
            return new Claim(command.paymentId(), command.invoiceId(), null, null, 0, 0, 0, null, null, List.of(), false, true);
        }
        boolean unknown = "pending".equals(state);
        if (unknown && row.get("error_code") == null && !Boolean.TRUE.equals(row.get("stale"))) {
            throw new CfdiConflictException("in_progress");
        }
        // A failed payment does not count, so other payments may have changed the balance and the installments.
        long balance = unknown ? previousBalance(command.paymentId()) : balance(command.invoiceId(), invoice);
        if (command.amountCents() > balance) {
            throw new InvalidCfdiRequestException(balance == 0 ? "already_paid" : "exceeds_balance");
        }
        int installment = unknown ? installmentOf(command.paymentId()) : liveCount(command.invoiceId()) + 1;
        jdbc.update("""
                UPDATE invoice_payment SET status = 'pending', error_code = NULL, provider_http_status = NULL,
                       installment = ?, previous_balance_cents = ?, attempts = attempts + 1, attempt_started_at = now(),
                       updated_at = now(), requested_by = ?
                WHERE id = ?
                """, installment, balance, command.actorId(), command.paymentId());
        return claimOf(command.paymentId(), invoice, installment, balance, command.amountCents(), paymentForm, paidAt, unknown);
    }

    private Claim claimOf(UUID id, Map<String, Object> invoice, int installment, long balance, long amount,
            String paymentForm, Instant paidAt, boolean recover) {
        UUID invoiceId = (UUID) invoice.get("id");
        return new Claim(id, invoiceId, (String) invoice.get("provider_customer_id"), invoice.get("fiscal_uuid").toString(),
                installment, balance, amount, paymentForm, paidAt,
                taxes(invoiceId, amount, ((Number) invoice.get("total_cents")).longValue()), recover, false);
    }

    /** Only a stamped, live PPD invoice whose receiver the provider knows takes payments. */
    private Map<String, Object> payableInvoice(UUID invoiceId) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT id, sale_id, status, payment_method, fiscal_uuid, total_cents, provider_customer_id,
                       superseded_at, cancellation_status
                FROM invoice WHERE id = ? FOR UPDATE
                """, invoiceId);
        if (rows.isEmpty()) {
            throw new CfdiNotFoundException(invoiceId);
        }
        Map<String, Object> invoice = rows.get(0);
        if (!"PPD".equals(invoice.get("payment_method"))) {
            throw new InvalidCfdiRequestException("not_ppd");
        }
        if (!"stamped".equals(invoice.get("status"))) {
            throw new CfdiConflictException("not_stamped");
        }
        String cancellation = (String) invoice.get("cancellation_status");
        if (invoice.get("superseded_at") != null || "accepted".equals(cancellation) || "pending".equals(cancellation)
                || "requested".equals(cancellation)) {
            throw new CfdiConflictException("already_cancelled");
        }
        if (invoice.get("provider_customer_id") == null) {
            throw new InvalidCfdiRequestException("customer_unknown");
        }
        return invoice;
    }

    private long balance(UUID invoiceId, Map<String, Object> invoice) {
        Long paid = jdbc.queryForObject("SELECT COALESCE(sum(amount_cents), 0) FROM invoice_payment WHERE invoice_id = ? AND "
                + LIVE, Long.class, invoiceId);
        return ((Number) invoice.get("total_cents")).longValue() - (paid == null ? 0 : paid);
    }

    private int liveCount(UUID invoiceId) {
        Integer count = jdbc.queryForObject("SELECT count(*) FROM invoice_payment WHERE invoice_id = ? AND " + LIVE,
                Integer.class, invoiceId);
        return count == null ? 0 : count;
    }

    private long previousBalance(UUID paymentId) {
        return jdbc.queryForObject("SELECT previous_balance_cents FROM invoice_payment WHERE id = ?", Long.class, paymentId);
    }

    private int installmentOf(UUID paymentId) {
        return jdbc.queryForObject("SELECT installment FROM invoice_payment WHERE id = ?", Integer.class, paymentId);
    }

    /**
     * The VAT inside a payment: for each rate of the invoice, the share of its base that the payment pays. Exempt
     * lines travelled without taxes in the invoice, so they carry none here either.
     */
    private List<PaidTax> taxes(UUID invoiceId, long amountCents, long invoiceTotalCents) {
        List<PaidTax> taxes = new ArrayList<>();
        jdbc.query("""
                SELECT l.tax_rate_bp, sum(l.subtotal_cents) AS base
                FROM invoice i JOIN sale_line l ON l.sale_id = i.sale_id
                WHERE i.id = ? AND l.tax_factor = 'rate'
                GROUP BY l.tax_rate_bp ORDER BY l.tax_rate_bp DESC
                """, rs -> {
            long base = rs.getLong("base");
            taxes.add(new PaidTax(rs.getInt("tax_rate_bp"), share(base, amountCents, invoiceTotalCents)));
        }, invoiceId);
        return taxes;
    }

    /** {@code base × paid / total}, rounded half up, in integer arithmetic. */
    static long share(long baseCents, long paidCents, long totalCents) {
        if (totalCents <= 0) {
            return 0;
        }
        return Math.floorDiv(baseCents * paidCents * 2 + totalCents, totalCents * 2);
    }

    // --- stamping -----------------------------------------------------------------------------------------------

    private Optional<PaymentView> recover(Claim claim, UUID actorId) {
        Optional<IssuedInvoice> found;
        try {
            found = provider.findByExternalId(claim.id().toString());
        } catch (FacturapiException failure) {
            markUnknown(claim.id());
            throw new ProviderNotDoneException(Reason.OUTCOME_UNKNOWN, null);
        }
        if (found.isEmpty() || found.get().uuid() == null) {
            return Optional.empty();
        }
        return Optional.of(saveStamped(claim, found.get(), true, actorId));
    }

    private PaymentView stamp(Claim claim, UUID actorId) {
        IssuedInvoice issued;
        try {
            issued = provider.createPaymentComplement(new PaymentComplementDraft(claim.customerId(), claim.id().toString(),
                    claim.paymentForm(), claim.paidAt(), claim.relatedUuid(), claim.installment(),
                    claim.previousBalanceCents(), claim.amountCents(), claim.taxes()));
        } catch (FacturapiNotConfiguredException failure) {
            markFailed(claim.id(), "provider_not_configured", null, actorId);
            throw new ProviderNotDoneException(Reason.PROVIDER_NOT_CONFIGURED, null);
        } catch (FacturapiRejectedException failure) {
            LOG.warn("Payment complement {} was rejected by the provider with HTTP {}", claim.id(), failure.status());
            markFailed(claim.id(), "provider_rejected", failure.status(), actorId);
            throw new ProviderNotDoneException(Reason.PROVIDER_REJECTED, failure.providerMessage());
        } catch (FacturapiException failure) {
            LOG.warn("Payment complement {}: the outcome of the stamping is unknown ({})", claim.id(), failure.getMessage());
            markUnknown(claim.id());
            throw new ProviderNotDoneException(Reason.OUTCOME_UNKNOWN, null);
        }
        if (issued.uuid() == null) {
            markUnknown(claim.id());
            throw new ProviderNotDoneException(Reason.OUTCOME_UNKNOWN, null);
        }
        return saveStamped(claim, issued, false, actorId);
    }

    private PaymentView saveStamped(Claim claim, IssuedInvoice issued, boolean recovered, UUID actorId) {
        UUID fiscalUuid;
        try {
            fiscalUuid = UUID.fromString(issued.uuid());
        } catch (IllegalArgumentException notAUuid) {
            markUnknown(claim.id());
            throw new ProviderNotDoneException(Reason.OUTCOME_UNKNOWN, null);
        }
        transaction.executeWithoutResult(status -> {
            jdbc.update("""
                    UPDATE invoice_payment SET status = 'stamped', provider_invoice_id = ?, fiscal_uuid = ?,
                           error_code = NULL, provider_http_status = NULL, stamped_at = now(), updated_at = now()
                    WHERE id = ?
                    """, issued.id(), fiscalUuid, claim.id());
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("invoiceId", claim.invoiceId().toString());
            detail.put("fiscalUuid", fiscalUuid.toString());
            detail.put("installment", claim.installment());
            detail.put("amountCents", claim.amountCents());
            detail.put("previousBalanceCents", claim.previousBalanceCents());
            detail.put("paymentForm", claim.paymentForm());
            detail.put("recovered", recovered);
            auditLog.record(new AuditEntry(actorId, "invoice.payment.stamped", "invoice_payment", claim.id(), null,
                    JSON.writeValueAsString(detail)));
        });
        LOG.info("Payment complement {} stamped for invoice {}", claim.id(), claim.invoiceId());
        return find(claim.id());
    }

    private void markFailed(UUID id, String errorCode, Integer httpStatus, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            jdbc.update("""
                    UPDATE invoice_payment SET status = 'failed', error_code = ?, provider_http_status = ?, updated_at = now()
                    WHERE id = ?
                    """, errorCode, httpStatus, id);
            auditLog.record(new AuditEntry(actorId, "invoice.payment.failed", "invoice_payment", id, null,
                    JSON.writeValueAsString(Map.of("errorCode", errorCode))));
        });
    }

    /** The payment stays pending (it still counts), so the next request looks it up before stamping again. */
    private void markUnknown(UUID id) {
        transaction.executeWithoutResult(status -> jdbc.update(
                "UPDATE invoice_payment SET error_code = 'provider_unavailable', updated_at = now() WHERE id = ?", id));
    }

    // --- reading ------------------------------------------------------------------------------------------------

    private static final String VIEW = """
            SELECT p.id, p.invoice_id, s.folio, p.installment, p.amount_cents, p.previous_balance_cents, p.payment_form,
                   p.paid_at, p.status, p.fiscal_uuid, p.error_code, p.cancellation_status
            FROM invoice_payment p JOIN invoice i ON i.id = p.invoice_id JOIN sale s ON s.id = i.sale_id""";

    private PaymentView find(UUID id) {
        List<PaymentView> found = transaction.execute(status -> jdbc.query(VIEW + " WHERE p.id = ?", (rs, row) -> view(rs), id));
        if (found == null || found.isEmpty()) {
            throw new CfdiNotFoundException(id);
        }
        return found.get(0);
    }

    private static PaymentView view(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new PaymentView(rs.getObject("id", UUID.class), rs.getObject("invoice_id", UUID.class), rs.getLong("folio"),
                rs.getInt("installment"), rs.getLong("amount_cents"), rs.getLong("previous_balance_cents"),
                rs.getString("payment_form"), rs.getTimestamp("paid_at").toInstant(), rs.getString("status"),
                rs.getObject("fiscal_uuid", UUID.class), rs.getString("error_code"), rs.getString("cancellation_status"));
    }
}
