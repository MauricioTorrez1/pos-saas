package io.github.mauriciotorrez1.pos.core.invoicing;

import java.util.List;
import java.util.Objects;

/**
 * Everything the provider needs to stamp a CFDI.
 *
 * @param customerId provider id of the receiver; for a global invoice, the id of the generic public receiver
 * @param lines at least one line
 * @param paymentForm SAT payment form code, such as {@code 01} for cash
 * @param cfdiUse SAT CFDI use code, such as {@code G03}; {@code S01} for a global invoice
 * @param type {@link InvoiceType#INCOME} for a sale, {@link InvoiceType#CREDIT_NOTE} for a return
 * @param globalPeriod set only for a global invoice, otherwise {@code null}
 * @param relatedInvoiceUuids fiscal UUIDs of the invoices a credit note refers to; empty otherwise
 * @param externalId our own reference, sent to the provider as {@code external_id} so an invoice whose stamping
 *     had an unknown outcome can be found again with {@link FiscalInvoicing#findByExternalId}; may be {@code null}
 * @param relationship SAT relation type of {@code relatedInvoiceUuids}: {@code 01} for a credit note, {@code 04} for
 *     a replacement; {@code null} means {@code 01}
 * @param paymentMethod SAT payment method, {@code PUE} or {@code PPD}; {@code null} lets the provider take {@code PUE}
 */
public record InvoiceDraft(
        String customerId,
        List<InvoiceLineDraft> lines,
        String paymentForm,
        String cfdiUse,
        InvoiceType type,
        GlobalPeriod globalPeriod,
        List<String> relatedInvoiceUuids,
        String externalId,
        String relationship,
        String paymentMethod) {

    /** Creates a draft without a SAT payment method, which the provider then takes as {@code PUE}. */
    public InvoiceDraft(String customerId, List<InvoiceLineDraft> lines, String paymentForm, String cfdiUse,
            InvoiceType type, GlobalPeriod globalPeriod, List<String> relatedInvoiceUuids, String externalId,
            String relationship) {
        this(customerId, lines, paymentForm, cfdiUse, type, globalPeriod, relatedInvoiceUuids, externalId, relationship,
                null);
    }

    /** Creates a draft whose related documents, if any, are credited (relation {@code 01}). */
    public InvoiceDraft(String customerId, List<InvoiceLineDraft> lines, String paymentForm, String cfdiUse,
            InvoiceType type, GlobalPeriod globalPeriod, List<String> relatedInvoiceUuids, String externalId) {
        this(customerId, lines, paymentForm, cfdiUse, type, globalPeriod, relatedInvoiceUuids, externalId, null, null);
    }

    /** Creates a draft without an external reference. */
    public InvoiceDraft(String customerId, List<InvoiceLineDraft> lines, String paymentForm, String cfdiUse,
            InvoiceType type, GlobalPeriod globalPeriod, List<String> relatedInvoiceUuids) {
        this(customerId, lines, paymentForm, cfdiUse, type, globalPeriod, relatedInvoiceUuids, null, null, null);
    }

    public InvoiceDraft {
        Objects.requireNonNull(customerId, "customerId");
        Objects.requireNonNull(paymentForm, "paymentForm");
        Objects.requireNonNull(cfdiUse, "cfdiUse");
        Objects.requireNonNull(type, "type");
        lines = List.copyOf(Objects.requireNonNull(lines, "lines"));
        relatedInvoiceUuids = relatedInvoiceUuids == null ? List.of() : List.copyOf(relatedInvoiceUuids);
        relationship = relationship == null ? "01" : relationship;
        if (lines.isEmpty()) {
            throw new IllegalArgumentException("an invoice needs at least one line");
        }
    }
}
