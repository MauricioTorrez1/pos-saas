package io.github.mauriciotorrez1.pos.core.invoicing;

import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleAlreadyInvoicedException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleInGlobalException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.SaleInPendingGlobalException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.InvalidLinkException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.NotSelfInvoiceableException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.TicketNotFoundException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.TooManyAttemptsException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceTicket.State;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * The public self-invoicing portal (F2-01, RF-057, ADR 0091): a buyer invoices their own ticket with the code it
 * prints and its total. The portal has no session, so the business is not known at first: the sale is found by its
 * code in a transaction that sees only the sales with that code (policy {@code sale_self_invoice_lookup}), and from
 * then on everything runs pinned to that sale's business, under the usual row-level security. Stamping goes through
 * {@link IndividualInvoiceService}, so the portal inherits its one-invoice-per-sale guarantee and its recovery.
 */
@Service
public class SelfInvoiceService {

    /** How long a download link works. */
    static final Duration LINK_LIFETIME = Duration.ofDays(1);

    private static final Logger LOG = LoggerFactory.getLogger(SelfInvoiceService.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("America/Mexico_City");
    private static final int WRONG_TOTALS_PER_CODE = 5;
    private static final int STAMPINGS_PER_MINUTE = 30;
    private static final String ALL = "all";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final IndividualInvoiceService invoices;
    private final InvoicingSettings settings;
    private final FiscalInvoicing provider;
    private final SelfInvoiceSigner signer;
    private final AuditLog auditLog;
    private final Clock clock;
    private final AttemptLimiter wrongTotals;
    private final AttemptLimiter stampings;

    SelfInvoiceService(JdbcTemplate jdbc, TransactionTemplate transaction, IndividualInvoiceService invoices,
            InvoicingSettings settings, FiscalInvoicing provider, SelfInvoiceSigner signer, AuditLog auditLog, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.invoices = invoices;
        this.settings = settings;
        this.provider = provider;
        this.signer = signer;
        this.auditLog = auditLog;
        this.clock = clock;
        this.wrongTotals = new AttemptLimiter(WRONG_TOTALS_PER_CODE, Duration.ofHours(1), clock);
        this.stampings = new AttemptLimiter(STAMPINGS_PER_MINUTE, Duration.ofMinutes(1), clock);
    }

    /**
     * Finds a ticket by its code and total and says whether the portal can invoice it.
     *
     * @param typedCode the code as the buyer typed it
     * @param totalCents the total of the ticket
     * @return the ticket
     * @throws TicketNotFoundException if no sale has that code and total
     * @throws TooManyAttemptsException if the code was tried with wrong totals too many times
     */
    public SelfInvoiceTicket lookup(String typedCode, long totalCents) {
        Located sale = locateUnpinned(typedCode, totalCents);
        return TenantContext.callAs(sale.tenantId(), () -> describe(sale.saleId()));
    }

    /**
     * Invoices a ticket to the buyer's fiscal data. Sending it again is safe: a ticket already invoiced to the same
     * RFC answers with that invoice, so a buyer who lost the answer can download it again.
     *
     * @param typedCode the code as the buyer typed it
     * @param totalCents the total of the ticket
     * @param receiver the buyer's fiscal data
     * @return the stamped invoice and its download link
     * @throws TicketNotFoundException if no sale has that code and total
     * @throws NotSelfInvoiceableException if the ticket cannot be invoiced from the portal
     * @throws InvalidFiscalDataException if the fiscal data breaks a SAT rule (nothing was sent)
     */
    public SelfInvoiceResult issue(String typedCode, long totalCents, Receiver receiver) {
        if (!stampings.tryAcquire(ALL)) {
            throw new TooManyAttemptsException();
        }
        Located sale = locateUnpinned(typedCode, totalCents);
        return TenantContext.callAs(sale.tenantId(), () -> issueFor(sale, receiver));
    }

    /**
     * A file of an invoice the portal handed out.
     *
     * @param fileName the name to save it as
     * @param contentType its media type
     * @param bytes its content
     */
    public record InvoiceFile(String fileName, String contentType, byte[] bytes) {
    }

    /** The two files of an invoice. */
    public enum FileKind {
        /** The printable representation. */
        PDF,
        /** The signed CFDI. */
        XML
    }

    /**
     * Downloads the PDF or the XML of an invoice with a link the portal signed.
     *
     * @param token the signed link
     * @param kind which file
     * @return the file
     * @throws InvalidLinkException if the link is not the core's or expired
     */
    public InvoiceFile download(String token, FileKind kind) {
        DownloadLink link = DownloadLink.read(token, signer, clock.instant()).orElseThrow(InvalidLinkException::new);
        return TenantContext.callAs(link.tenantId(), () -> {
            Map<String, Object> invoice = transaction.execute(status -> jdbc.queryForList("""
                    SELECT provider_invoice_id, fiscal_uuid FROM invoice WHERE id = ? AND status = 'stamped'
                    """, link.invoiceId()).stream().findFirst().orElse(null));
            if (invoice == null) {
                throw new InvalidLinkException();
            }
            String providerId = (String) invoice.get("provider_invoice_id");
            String name = "factura-" + invoice.get("fiscal_uuid");
            return kind == FileKind.PDF
                    ? new InvoiceFile(name + ".pdf", "application/pdf", provider.downloadPdf(providerId))
                    : new InvoiceFile(name + ".xml", "application/xml", provider.downloadXml(providerId));
        });
    }

    // --- finding the sale -------------------------------------------------------------------------------------

    private record Located(UUID tenantId, UUID saleId) {
    }

    private record Candidate(UUID tenantId, UUID saleId, long totalCents) {
    }

    /** Finds the sale with no business pinned: a signed-in buyer sends their own, and the code alone decides. */
    private Located locateUnpinned(String typedCode, long totalCents) {
        return TenantContext.callWithout(() -> locate(typedCode, totalCents));
    }

    private Located locate(String typedCode, long totalCents) {
        String code = SelfInvoiceCode.normalize(typedCode).orElseThrow(TicketNotFoundException::new);
        if (wrongTotals.isExhausted(code)) {
            throw new TooManyAttemptsException();
        }
        if (TenantContext.current().isPresent()) {
            throw new IllegalStateException("The portal must look a code up without a business pinned");
        }
        List<Candidate> withCode = transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.self_invoice_code', ?, true)", String.class, code);
            return jdbc.query("SELECT tenant_id, id, total_cents FROM sale WHERE self_invoice_code = ?",
                    (rs, row) -> new Candidate(rs.getObject("tenant_id", UUID.class), rs.getObject("id", UUID.class),
                            rs.getLong("total_cents")), code);
        });
        List<Candidate> matching = withCode.stream().filter(candidate -> candidate.totalCents() == totalCents).toList();
        if (matching.size() != 1) {
            if (!withCode.isEmpty() && matching.isEmpty()) {
                wrongTotals.tryAcquire(code);
            }
            if (matching.size() > 1) {
                LOG.warn("Two sales share a self-invoicing code and a total; the portal refuses both");
            }
            throw new TicketNotFoundException();
        }
        return new Located(matching.get(0).tenantId(), matching.get(0).saleId());
    }

    /** Must run pinned to the sale's business. */
    private SelfInvoiceTicket describe(UUID saleId) {
        return transaction.execute(status -> {
            Map<String, Object> sale = jdbc.queryForMap("""
                    SELECT s.folio, s.total_cents, t.name,
                           COALESCE(s.business_date, (s.completed_at AT TIME ZONE 'America/Mexico_City')::date) AS day
                    FROM sale s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = ?
                    """, saleId);
            LocalDate day = ((java.sql.Date) sale.get("day")).toLocalDate();
            LocalDate lastDay = YearMonth.from(day).atEndOfMonth();
            return new SelfInvoiceTicket((String) sale.get("name"), ((Number) sale.get("folio")).longValue(), day,
                    ((Number) sale.get("total_cents")).longValue(), lastDay, state(saleId, lastDay));
        });
    }

    /**
     * The order matters: an invoice already issued wins, so its buyer can always download it again. A sale in a
     * global invoice sends the buyer to the store, because the global must be cancelled and issued again (ADR 0080),
     * unless the business lets the portal invoice it (ADR 0093). A global still being stamped always sends them there.
     */
    private State state(UUID saleId, LocalDate lastDay) {
        if (liveInvoiceTaxId(saleId) != null) {
            return State.ALREADY_INVOICED;
        }
        if (LocalDate.now(clock.withZone(BUSINESS_ZONE)).isAfter(lastDay)) {
            return State.OUT_OF_WINDOW;
        }
        boolean returned = jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM sale_return WHERE sale_id = ?)",
                Boolean.class, saleId);
        if (returned) {
            return State.HAS_RETURNS;
        }
        List<String> global = jdbc.queryForList("""
                SELECT g.status FROM global_invoice_sale l
                JOIN global_invoice g ON g.tenant_id = l.tenant_id AND g.id = l.global_invoice_id
                WHERE l.sale_id = ? AND l.released_at IS NULL AND g.status IN ('pending', 'stamped')
                """, String.class, saleId);
        if (global.isEmpty()) {
            return State.AVAILABLE;
        }
        boolean portalMayInvoice = "stamped".equals(global.get(0))
                && settings.saleInGlobalPolicy().allows(InvoiceChannel.PORTAL);
        return portalMayInvoice ? State.AVAILABLE : State.IN_GLOBAL;
    }

    /** The RFC of the stamped, live invoice of the sale, or null when it has none. */
    private String liveInvoiceTaxId(UUID saleId) {
        return jdbc.queryForList("""
                SELECT receiver_tax_id FROM invoice
                WHERE sale_id = ? AND status = 'stamped' AND superseded_at IS NULL
                  AND cancellation_status IS DISTINCT FROM 'accepted'
                ORDER BY created_at DESC LIMIT 1
                """, String.class, saleId).stream().findFirst().orElse(null);
    }

    // --- invoicing --------------------------------------------------------------------------------------------

    /** Must run pinned to the sale's business. */
    private SelfInvoiceResult issueFor(Located sale, Receiver receiver) {
        SelfInvoiceTicket ticket = describe(sale.saleId());
        String taxId = receiver == null || receiver.taxId() == null ? null : receiver.taxId().trim().toUpperCase();
        if (ticket.state() == State.ALREADY_INVOICED) {
            return existingFor(sale, ticket, taxId);
        }
        if (ticket.state() != State.AVAILABLE) {
            throw new NotSelfInvoiceableException(ticket.state());
        }
        InvoiceResult stamped;
        try {
            stamped = invoices.issue(new IssueInvoiceCommand(sale.saleId(), receiver, null, productKeys(sale.saleId()),
                    null, null), InvoiceChannel.PORTAL);
        } catch (SaleAlreadyInvoicedException raced) {
            return existingFor(sale, ticket, taxId);
        } catch (SaleInPendingGlobalException | SaleInGlobalException inGlobal) {
            throw new NotSelfInvoiceableException(State.IN_GLOBAL);
        }
        boolean emailSent = email(stamped, receiver);
        audit(sale, stamped, emailSent);
        return new SelfInvoiceResult(stamped.fiscalUuid(), ticket.folio(), stamped.totalCents(), emailSent,
                DownloadLink.issue(sale.tenantId(), stamped.invoiceId(), clock.instant().plus(LINK_LIFETIME), signer));
    }

    /** A second request of the same buyer gets the same invoice; anyone else learns only that it is invoiced. */
    private SelfInvoiceResult existingFor(Located sale, SelfInvoiceTicket ticket, String taxId) {
        Map<String, Object> invoice = transaction.execute(status -> jdbc.queryForList("""
                SELECT id, fiscal_uuid, total_cents, receiver_tax_id FROM invoice
                WHERE sale_id = ? AND status = 'stamped' AND superseded_at IS NULL
                  AND cancellation_status IS DISTINCT FROM 'accepted'
                ORDER BY created_at DESC LIMIT 1
                """, sale.saleId()).stream().findFirst().orElse(null));
        if (invoice == null || taxId == null || !taxId.equals(invoice.get("receiver_tax_id"))) {
            throw new NotSelfInvoiceableException(State.ALREADY_INVOICED);
        }
        UUID invoiceId = (UUID) invoice.get("id");
        return new SelfInvoiceResult((UUID) invoice.get("fiscal_uuid"), ticket.folio(),
                ((Number) invoice.get("total_cents")).longValue(), false,
                DownloadLink.issue(sale.tenantId(), invoiceId, clock.instant().plus(LINK_LIFETIME), signer));
    }

    /** The SAT product key of each line, from the catalog; lines whose product has none use the default key. */
    private Map<UUID, String> productKeys(UUID saleId) {
        Map<UUID, String> keys = new HashMap<>();
        transaction.executeWithoutResult(status -> jdbc.query("""
                SELECT l.id, p.sat_product_key FROM sale_line l
                JOIN product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                WHERE l.sale_id = ? AND p.sat_product_key IS NOT NULL
                """, rs -> {
            keys.put(rs.getObject("id", UUID.class), rs.getString("sat_product_key"));
        }, saleId));
        return keys;
    }

    /** E-mailing is a courtesy: the invoice exists and downloads even when the provider cannot send it. */
    private boolean email(InvoiceResult stamped, Receiver receiver) {
        if (receiver.email() == null || receiver.email().isBlank()) {
            return false;
        }
        try {
            provider.sendByEmail(stamped.providerInvoiceId(), receiver.email().trim());
            return true;
        } catch (FacturapiException failure) {
            LOG.warn("Invoice {} was stamped but the provider did not e-mail it ({})", stamped.invoiceId(),
                    failure.getMessage());
            return false;
        }
    }

    private void audit(Located sale, InvoiceResult stamped, boolean emailSent) {
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("saleId", sale.saleId().toString());
        detail.put("fiscalUuid", stamped.fiscalUuid().toString());
        detail.put("channel", "self_invoice_portal");
        detail.put("emailSent", emailSent);
        transaction.executeWithoutResult(status -> auditLog.record(new AuditEntry(null, "invoice.self_invoiced",
                "invoice", stamped.invoiceId(), null, JSON.writeValueAsString(detail))));
    }

    // --- download links ---------------------------------------------------------------------------------------

    /** A link that downloads one invoice of one business until it expires; the signature makes it unforgeable. */
    private record DownloadLink(UUID tenantId, UUID invoiceId) {

        static String issue(UUID tenantId, UUID invoiceId, Instant expiry, SelfInvoiceSigner signer) {
            String payload = tenantId + "." + invoiceId + "." + expiry.getEpochSecond();
            return payload + "." + signer.sign(payload);
        }

        static Optional<DownloadLink> read(String token, SelfInvoiceSigner signer, Instant now) {
            String[] parts = token == null ? new String[0] : token.split("\\.");
            if (parts.length != 4 || !signer.verify(parts[0] + "." + parts[1] + "." + parts[2], parts[3])) {
                return Optional.empty();
            }
            try {
                if (!now.isBefore(Instant.ofEpochSecond(Long.parseLong(parts[2])))) {
                    return Optional.empty();
                }
                return Optional.of(new DownloadLink(UUID.fromString(parts[0]), UUID.fromString(parts[1])));
            } catch (IllegalArgumentException malformed) {
                return Optional.empty();
            }
        }
    }
}
