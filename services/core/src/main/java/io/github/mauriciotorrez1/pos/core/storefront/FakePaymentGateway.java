package io.github.mauriciotorrez1.pos.core.storefront;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * The payment provider while there is no real one (ADR 0162): it opens nothing and only hands back a reference, so
 * the order waits for payment until the owner contacts the buyer or it expires. Tests confirm its payments through
 * {@link WebOrderPayments#confirmPaid}. Active unless {@code storefront.payments.provider} names another one.
 */
@Component
@ConditionalOnProperty(name = "storefront.payments.provider", havingValue = FakePaymentGateway.NAME, matchIfMissing = true)
class FakePaymentGateway implements PaymentGateway {

    /** The name stored with the orders it takes. */
    static final String NAME = "fake";

    @Override
    public String provider() {
        return NAME;
    }

    @Override
    public PaymentStart start(PaymentRequest request) {
        return new PaymentStart("fake_" + request.orderId(), null);
    }
}
