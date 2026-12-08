package io.github.mauriciotorrez1.pos.core.invoicing;

import java.time.Instant;
import java.util.List;
import java.util.Objects;

/**
 * A payment complement (CFDI of type P, «Pagos 2.0») to stamp: one payment against one PPD invoice (ADR 0095).
 *
 * @param customerId the provider's id of the receiver, the same as in the paid invoice
 * @param externalId our own id of the payment, sent as {@code external_id} so a lost answer can be looked up
 * @param paymentForm SAT payment form of this payment, such as {@code 03} for a transfer
 * @param paidAt when the money was received
 * @param relatedFiscalUuid fiscal UUID of the PPD invoice this payment pays
 * @param installment SAT NumParcialidad: which live payment of the invoice this is, from 1
 * @param previousBalanceCents SAT ImpSaldoAnt: what was owed before this payment
 * @param amountCents SAT ImpPagado: what this payment pays
 * @param taxes the VAT inside the payment, per rate, in proportion to what it pays of the invoice; empty when the
 *     invoice carried no taxes
 */
public record PaymentComplementDraft(String customerId, String externalId, String paymentForm, Instant paidAt,
        String relatedFiscalUuid, int installment, long previousBalanceCents, long amountCents, List<PaidTax> taxes) {

    public PaymentComplementDraft {
        Objects.requireNonNull(customerId, "customerId");
        Objects.requireNonNull(externalId, "externalId");
        Objects.requireNonNull(paymentForm, "paymentForm");
        Objects.requireNonNull(paidAt, "paidAt");
        Objects.requireNonNull(relatedFiscalUuid, "relatedFiscalUuid");
        taxes = taxes == null ? List.of() : List.copyOf(taxes);
    }

    /**
     * The VAT of one rate inside a payment.
     *
     * @param rateBasisPoints the rate, such as {@code 1600} for 16 %
     * @param baseCents the base of that rate the payment covers, before VAT
     */
    public record PaidTax(int rateBasisPoints, long baseCents) {
    }
}
