package io.github.mauriciotorrez1.pos.core.storefront;

import java.net.URI;
import java.time.Instant;
import java.util.UUID;

/**
 * The port to whoever takes the payment of a web order (ADR 0162). F3-05 adds the real provider (a payment link
 * confirmed by webhook); until then {@link FakePaymentGateway} answers locally and in tests. Card data never reaches
 * the core: the provider hosts the payment page and the core only learns the result, through
 * {@link WebOrderPayments#confirmPaid}.
 *
 * <p>It is called after the order committed, outside any transaction, so a slow provider never holds the locks of
 * the stock. If it fails the order stays awaiting payment without a reference and simply expires.
 */
public interface PaymentGateway {

    /**
     * Names the provider, stored with every order.
     *
     * @return a short lower-case name, such as {@code fake}
     */
    String provider();

    /**
     * Opens a payment for an order.
     *
     * @param request what to charge
     * @return the provider's reference and, when it hosts a page, where the buyer pays
     */
    PaymentStart start(PaymentRequest request);

    /**
     * What to charge.
     *
     * @param tenantId the business
     * @param orderId the order, also the idempotency key at the provider
     * @param totalCents the amount in cents, VAT included
     * @param expiresAt after this the order no longer holds its stock, so the payment should not be taken
     */
    record PaymentRequest(UUID tenantId, UUID orderId, long totalCents, Instant expiresAt) {
    }

    /**
     * A payment the provider opened.
     *
     * @param reference the provider's id of the payment
     * @param checkoutUrl the https page where the buyer pays, or {@code null} when the provider has none
     */
    record PaymentStart(String reference, URI checkoutUrl) {
    }
}
