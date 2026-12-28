package io.github.mauriciotorrez1.pos.core.invoicing;

import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.InvoiceInProgressException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.InvoiceNotIssuedException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.InvoiceNotIssuedException.Reason;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.NotReplaceableException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleAlreadyInvoicedException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleInGlobalException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleInPendingGlobalException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleNotFoundException;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.sales.SaleLookup;
import io.github.mauriciotorrez1.pos.core.sales.SaleView;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.time.Duration;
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
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * Issues the CFDI of one sale (RF-035, ADR 0050). Stamping has an effect outside the database that cannot be
 * undone, so the flow is built around that:
 *
 * <ol>
 *   <li>The attempt is recorded as {@code pending} in its own transaction and committed <em>before</em> calling the
 *       provider. The unique constraint on the sale makes two requests take turns, and the second one sees the first.
 *   <li>No database transaction stays open during the HTTP call.
 *   <li>The invoice is sent with our invoice id as {@code external_id}. If the answer is lost, the next attempt
 *       <em>looks the invoice up by that id first</em> and only stamps again when the provider has none.
 *   <li>The result is saved with its audit entry in one transaction.
 * </ol>
 */
@Service
public class IndividualInvoiceService {

    private static final Logger LOG = LoggerFactory.getLogger(IndividualInvoiceService.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final SaleLookup sales;
    private final FiscalInvoicing provider;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final InvoicingSettings settings;
    private final String defaultProductKey;
    private final Duration attemptLease;

    IndividualInvoiceService(SaleLookup sales, FiscalInvoicing provider, JdbcTemplate jdbc,
            TransactionTemplate transaction, AuditLog auditLog, InvoicingSettings settings,
            @Value("${invoicing.default-sat-product-key:}") String defaultProductKey,
            @Value("${invoicing.attempt-lease:PT2M}") Duration attemptLease) {
        this.sales = sales;
        this.provider = provider;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.settings = settings;
        this.defaultProductKey = defaultProductKey;
        this.attemptLease = attemptLease;
    }

    /**
     * Invoices a sale to a receiver, or finishes an earlier attempt that did not end.
     *
     * @param command the sale, the receiver and the user who asks
     * @return the stamped invoice
     * @throws InvalidFiscalDataException if the receiver or a SAT key breaks a rule (nothing was sent)
     * @throws SaleNotFoundException if the core has no such sale
     * @throws SaleAlreadyInvoicedException if the sale already has a stamped invoice
     * @throws InvoiceInProgressException if another request is stamping the sale right now
     * @throws SaleInPendingGlobalException if a global invoice that holds the sale is being stamped
     * @throws SaleInGlobalException if the sale is in a stamped global and the business refuses it (ADR 0093)
     * @throws NotReplaceableException if the invoice to replace is not a live, stamped invoice of the sale
     * @throws InvoiceNotIssuedException if the provider refused, is not configured or did not answer
     */
    public InvoiceResult issue(IssueInvoiceCommand command) {
        return issue(command, InvoiceChannel.PANEL);
    }

    /**
     * Invoices a sale for a channel, whose access to sales already in a stamped global the settings decide.
     *
     * @param command the sale, the receiver and the user who asks
     * @param channel who asks: the panel or the public portal
     * @return the stamped invoice
     */
    InvoiceResult issue(IssueInvoiceCommand command, InvoiceChannel channel) {
        Receiver receiver = normalize(command.receiver());
        List<FieldError> errors = new ArrayList<>(FiscalDataValidator.validate(receiver));
        SaleView sale = sales.find(command.saleId()).orElseThrow(() -> new SaleNotFoundException(command.saleId()));
        List<InvoiceLineDraft> lines = lines(sale, command.satProductKeys(), errors);
        String paymentMethod = paymentMethod(command.paymentMethod(), errors);
        String paymentForm = "PPD".equals(paymentMethod)
                ? deferredPaymentForm(command.paymentForm(), errors)
                : paymentForm(sale, command.paymentForm(), errors);
        if (!errors.isEmpty()) {
            throw new InvalidFiscalDataException(errors);
        }

        Claim claim = transaction.execute(status -> claim(sale, receiver, command.replacesInvoiceId(), command.actorId(),
                channel, paymentMethod));
        if (claim.recover()) {
            Optional<InvoiceResult> recovered = recover(claim.id(), sale, command.actorId());
            if (recovered.isPresent()) {
                return recovered.get();
            }
        }
        return stamp(claim.id(), sale, receiver, lines, paymentForm, paymentMethod, claim.replacedFiscalUuid(),
                command.actorId());
    }

    // --- claiming the sale ------------------------------------------------------------------------------------

    private record Claim(UUID id, boolean recover, String replacedFiscalUuid) {
    }

    private static final String ATTEMPT_SELECT = """
            SELECT id, status, error_code, fiscal_uuid, provider_invoice_id, total_cents,
                   (attempt_started_at < now() - make_interval(secs => ?)) AS stale
            FROM invoice""";

    /**
     * Claims the sale under the invoicing lock (ADR 0080). A sale has one live invoice: the newest one that no accepted
     * cancellation superseded. A replacement (ADR 0082) is the one exception, claimed by the invoice it replaces.
     */
    private Claim claim(SaleView sale, Receiver receiver, UUID replacesInvoiceId, UUID actorId,
            InvoiceChannel channel, String paymentMethod) {
        InvoicingLock.acquire(jdbc);
        UUID overlappedGlobal = stampedGlobalHolding(sale.id(), channel);
        String replacedFiscalUuid = replacesInvoiceId == null ? null : replaceable(replacesInvoiceId, sale.id());
        List<Map<String, Object>> live = replacesInvoiceId == null
                ? jdbc.queryForList(ATTEMPT_SELECT + " WHERE sale_id = ? AND superseded_at IS NULL"
                        + " AND (replaces_invoice_id IS NULL OR status = 'stamped') ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
                        attemptLease.toSeconds(), sale.id())
                : jdbc.queryForList(ATTEMPT_SELECT + " WHERE replaces_invoice_id = ? FOR UPDATE",
                        attemptLease.toSeconds(), replacesInvoiceId);
        if (live.isEmpty()) {
            UUID id = Uuid7.next();
            jdbc.update("""
                    INSERT INTO invoice (id, sale_id, status, receiver_tax_id, requested_by, overlaps_global_invoice_id,
                                         replaces_invoice_id, payment_method)
                    VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)
                    """, id, sale.id(), receiver.taxId(), actorId, overlappedGlobal, replacesInvoiceId, paymentMethod);
            return new Claim(id, false, replacedFiscalUuid);
        }
        Map<String, Object> row = live.get(0);
        UUID existingId = (UUID) row.get("id");
        String state = (String) row.get("status");
        if ("stamped".equals(state)) {
            throw new SaleAlreadyInvoicedException(new InvoiceResult(existingId, sale.id(), "stamped",
                    (UUID) row.get("fiscal_uuid"), (String) row.get("provider_invoice_id"), ((Number) row.get("total_cents")).longValue()));
        }
        boolean outcomeUnknown = "pending".equals(state);
        boolean finishedUnknown = outcomeUnknown && row.get("error_code") != null;
        boolean abandoned = outcomeUnknown && Boolean.TRUE.equals(row.get("stale"));
        if (outcomeUnknown && !finishedUnknown && !abandoned) {
            throw new InvoiceInProgressException(sale.id());
        }
        jdbc.update("""
                UPDATE invoice SET status = 'pending', error_code = NULL, provider_http_status = NULL,
                       attempts = attempts + 1, attempt_started_at = now(), updated_at = now(), requested_by = ?,
                       overlaps_global_invoice_id = ?, payment_method = ?
                WHERE id = ?
                """, actorId, overlappedGlobal, paymentMethod, existingId);
        return new Claim(existingId, outcomeUnknown, replacedFiscalUuid);
    }

    /** The invoice to replace must be stamped, live and of the same sale, and not already being cancelled for good. */
    private String replaceable(UUID invoiceId, UUID saleId) {
        List<UUID> fiscalUuid = jdbc.queryForList("""
                SELECT fiscal_uuid FROM invoice
                WHERE id = ? AND sale_id = ? AND status = 'stamped' AND superseded_at IS NULL
                  AND cancellation_status IS DISTINCT FROM 'accepted' AND cancellation_status IS DISTINCT FROM 'pending'
                """, UUID.class, invoiceId, saleId);
        if (fiscalUuid.isEmpty()) {
            throw new NotReplaceableException(invoiceId);
        }
        return fiscalUuid.get(0).toString();
    }

    /**
     * A customer may still ask for the invoice of a sale that went into a global (ADR 0080). If that global is stamped,
     * this invoice is issued and records it, so the global can be cancelled with SAT motive 04 and issued again
     * without the sale. If the global is being stamped right now, the request must wait. The settings of the business
     * may refuse it, or let only the panel do it (ADR 0093).
     */
    private UUID stampedGlobalHolding(UUID saleId, InvoiceChannel channel) {
        List<Map<String, Object>> holding = jdbc.queryForList("""
                SELECT g.id, g.status FROM global_invoice_sale l
                JOIN global_invoice g ON g.tenant_id = l.tenant_id AND g.id = l.global_invoice_id
                WHERE l.sale_id = ? AND l.released_at IS NULL
                """, saleId);
        if (holding.isEmpty()) {
            return null;
        }
        if (!"stamped".equals(holding.get(0).get("status"))) {
            throw new SaleInPendingGlobalException(saleId);
        }
        UUID globalId = (UUID) holding.get(0).get("id");
        if (!settings.saleInGlobalPolicy().allows(channel)) {
            throw new SaleInGlobalException(saleId, globalId);
        }
        return globalId;
    }

    // --- resolving an attempt of unknown outcome --------------------------------------------------------------

    /** Asks the provider whether the earlier attempt did stamp. Only when it did not is it safe to stamp again. */
    private Optional<InvoiceResult> recover(UUID invoiceId, SaleView sale, UUID actorId) {
        Optional<IssuedInvoice> found;
        try {
            found = provider.findByExternalId(invoiceId.toString());
        } catch (FacturapiException failure) {
            LOG.warn("Invoice {}: could not check the provider before retrying ({})", invoiceId, failure.getMessage());
            markUnknown(invoiceId, failure);
            throw new InvoiceNotIssuedException(Reason.OUTCOME_UNKNOWN, invoiceId, null);
        }
        if (found.isEmpty()) {
            return Optional.empty();
        }
        Optional<UUID> fiscalUuid = fiscalUuidOf(found.get());
        if (fiscalUuid.isEmpty()) {
            markUnknown(invoiceId, null);
            throw new InvoiceNotIssuedException(Reason.OUTCOME_UNKNOWN, invoiceId, null);
        }
        LOG.info("Invoice {} was already stamped at the provider; saving it instead of stamping again", invoiceId);
        return Optional.of(saveStamped(invoiceId, sale, found.get(), fiscalUuid.get(), null, null, true, actorId));
    }

    // --- stamping ---------------------------------------------------------------------------------------------

    private InvoiceResult stamp(UUID invoiceId, SaleView sale, Receiver receiver, List<InvoiceLineDraft> lines,
            String paymentForm, String paymentMethod, String replacedFiscalUuid, UUID actorId) {
        IssuedInvoice issued;
        String customerId;
        try {
            FiscalCustomer customer = provider.createCustomer(new FiscalCustomerData(receiver.legalName(),
                    receiver.taxId(), receiver.taxRegime(), receiver.zipCode(), receiver.email()));
            customerId = customer.id();
            List<String> related = replacedFiscalUuid == null ? List.of() : List.of(replacedFiscalUuid);
            issued = provider.createInvoice(new InvoiceDraft(customer.id(), lines, paymentForm, receiver.cfdiUse(),
                    InvoiceType.INCOME, null, related, invoiceId.toString(), replacedFiscalUuid == null ? null : "04",
                    paymentMethod));
        } catch (FacturapiNotConfiguredException failure) {
            markFailed(invoiceId, sale, "provider_not_configured", null, actorId);
            throw new InvoiceNotIssuedException(Reason.PROVIDER_NOT_CONFIGURED, invoiceId, null);
        } catch (FacturapiRejectedException failure) {
            LOG.warn("Invoice {} was rejected by the provider with HTTP {}", invoiceId, failure.status());
            markFailed(invoiceId, sale, "provider_rejected", failure.status(), actorId);
            throw new InvoiceNotIssuedException(Reason.PROVIDER_REJECTED, invoiceId, failure.providerMessage());
        } catch (FacturapiException failure) {
            LOG.warn("Invoice {}: the outcome of the stamping is unknown ({})", invoiceId, failure.getMessage());
            markUnknown(invoiceId, failure);
            throw new InvoiceNotIssuedException(Reason.OUTCOME_UNKNOWN, invoiceId, null);
        }
        Optional<UUID> fiscalUuid = fiscalUuidOf(issued);
        if (fiscalUuid.isEmpty()) {
            markUnknown(invoiceId, null);
            throw new InvoiceNotIssuedException(Reason.OUTCOME_UNKNOWN, invoiceId, null);
        }
        return saveStamped(invoiceId, sale, issued, fiscalUuid.get(), receiver.taxId(), customerId, false, actorId);
    }

    private static Optional<UUID> fiscalUuidOf(IssuedInvoice issued) {
        if (issued.uuid() == null) {
            return Optional.empty();
        }
        try {
            return Optional.of(UUID.fromString(issued.uuid()));
        } catch (IllegalArgumentException notAUuid) {
            return Optional.empty();
        }
    }

    // --- saving the outcome -----------------------------------------------------------------------------------

    private InvoiceResult saveStamped(UUID invoiceId, SaleView sale, IssuedInvoice issued, UUID fiscalUuid,
            String receiverTaxId, String customerId, boolean recovered, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            jdbc.update("""
                    UPDATE invoice SET status = 'stamped', provider_invoice_id = ?, fiscal_uuid = ?, total_cents = ?,
                           error_code = NULL, provider_http_status = NULL, stamped_at = now(), updated_at = now(),
                           receiver_tax_id = COALESCE(?, receiver_tax_id),
                           provider_customer_id = COALESCE(?, provider_customer_id)
                    WHERE id = ?
                    """, issued.id(), fiscalUuid, issued.totalCents(), receiverTaxId, customerId, invoiceId);
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("saleId", sale.id().toString());
            detail.put("providerInvoiceId", issued.id());
            detail.put("fiscalUuid", fiscalUuid.toString());
            detail.put("totalCents", issued.totalCents());
            detail.put("totalMatchesSale", issued.totalCents() == sale.totalCents());
            detail.put("recovered", recovered);
            UUID overlapped = jdbc.queryForObject("SELECT overlaps_global_invoice_id FROM invoice WHERE id = ?", UUID.class, invoiceId);
            if (overlapped != null) {
                detail.put("overlapsGlobalInvoiceId", overlapped.toString());
            }
            auditLog.record(new AuditEntry(actorId, "invoice.stamped", "invoice", invoiceId, null, json(detail)));
        });
        LOG.info("Invoice {} stamped for sale {}", invoiceId, sale.id());
        return new InvoiceResult(invoiceId, sale.id(), "stamped", fiscalUuid, issued.id(), issued.totalCents());
    }

    private void markFailed(UUID invoiceId, SaleView sale, String errorCode, Integer httpStatus, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            jdbc.update("""
                    UPDATE invoice SET status = 'failed', error_code = ?, provider_http_status = ?, updated_at = now()
                    WHERE id = ?
                    """, errorCode, httpStatus, invoiceId);
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("saleId", sale.id().toString());
            detail.put("errorCode", errorCode);
            detail.put("providerHttpStatus", httpStatus);
            auditLog.record(new AuditEntry(actorId, "invoice.failed", "invoice", invoiceId, null, json(detail)));
        });
    }

    /** The attempt ended without an answer: it stays pending, flagged so the next request may look it up and go on. */
    private void markUnknown(UUID invoiceId, FacturapiException failure) {
        Integer httpStatus = failure instanceof FacturapiUnavailableException unavailable && unavailable.status() > 0
                ? unavailable.status() : null;
        transaction.executeWithoutResult(status -> jdbc.update("""
                UPDATE invoice SET error_code = 'provider_unavailable', provider_http_status = ?, updated_at = now()
                WHERE id = ?
                """, httpStatus, invoiceId));
    }

    private static String json(Map<String, Object> detail) {
        return JSON.writeValueAsString(detail);
    }

    // --- building the invoice ---------------------------------------------------------------------------------

    private List<InvoiceLineDraft> lines(SaleView sale, Map<UUID, String> productKeys, List<FieldError> errors) {
        List<InvoiceLineDraft> lines = new ArrayList<>();
        for (int index = 0; index < sale.lines().size(); index++) {
            SaleView.Line line = sale.lines().get(index);
            String key = productKeys != null && productKeys.get(line.id()) != null ? productKeys.get(line.id()) : defaultProductKey;
            if (key == null || key.isBlank()) {
                errors.add(new FieldError("lines[" + index + "].satProductKey", "required"));
                continue;
            }
            if (!FiscalDataValidator.isProductKey(key.trim())) {
                errors.add(new FieldError("lines[" + index + "].satProductKey", "invalid_format"));
                continue;
            }
            Integer tax = "rate".equals(line.taxFactor()) ? line.taxRateBasisPoints() : null;
            lines.add(new InvoiceLineDraft(line.productName(), key.trim(), satUnitKey(line.unit()), unitName(line.unit()),
                    line.unitPriceE4(), line.quantityMilli(), tax));
        }
        return lines;
    }

    private static String satUnitKey(String unit) {
        return switch (unit) {
            case "meter" -> "MTR";
            case "kilogram" -> "KGM";
            case "liter" -> "LTR";
            default -> "H87";
        };
    }

    private static String unitName(String unit) {
        return switch (unit) {
            case "meter" -> "Metro";
            case "kilogram" -> "Kilogramo";
            case "liter" -> "Litro";
            default -> "Pieza";
        };
    }

    /** One payment form per CFDI: the one of the largest payment unless the caller says otherwise. */
    private static String paymentForm(SaleView sale, String requested, List<FieldError> errors) {
        if (requested != null) {
            if (!FiscalDataValidator.isPaymentForm(requested)) {
                errors.add(new FieldError("paymentForm", "invalid_format"));
            }
            return requested;
        }
        String method = sale.payments().isEmpty() ? "cash" : sale.payments().get(0).method();
        return switch (method) {
            case "transfer" -> "03";
            case "card", "card_manual" -> "04";
            // Club points are an electronic purse in the SAT catalog (F2-06, ADR 0101).
            case "points" -> "05";
            // The online shop is paid through a payment provider, an intermediary in the SAT catalog (ADR 0165).
            case "web" -> "31";
            default -> "01";
        };
    }

    /** {@code PUE} unless the request asks for {@code PPD}: an invoice paid later, in payments (ADR 0095). */
    private static String paymentMethod(String requested, List<FieldError> errors) {
        if (requested == null || requested.isBlank()) {
            return "PUE";
        }
        String method = requested.trim().toUpperCase();
        if (!"PUE".equals(method) && !"PPD".equals(method)) {
            errors.add(new FieldError("paymentMethod", "invalid_value"));
        }
        return method;
    }

    /** A PPD invoice is not paid yet, so the SAT asks for payment form 99 «Por definir»; each payment says its own. */
    private static String deferredPaymentForm(String requested, List<FieldError> errors) {
        if (requested != null && !"99".equals(requested.trim())) {
            errors.add(new FieldError("paymentForm", "must_be_99_for_ppd"));
        }
        return "99";
    }

    private static Receiver normalize(Receiver receiver) {
        if (receiver == null) {
            return null;
        }
        return new Receiver(
                receiver.legalName() == null ? null : receiver.legalName().trim().replaceAll("\\s+", " "),
                receiver.taxId() == null ? null : receiver.taxId().trim().toUpperCase(),
                receiver.taxRegime() == null ? null : receiver.taxRegime().trim(),
                receiver.cfdiUse() == null ? null : receiver.cfdiUse().trim().toUpperCase(),
                receiver.zipCode() == null ? null : receiver.zipCode().trim(),
                receiver.email() == null || receiver.email().isBlank() ? null : receiver.email().trim());
    }
}
