package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Consumes {@link WebOrderEvent.Paid} after the payment was committed, on its own thread, so the webhook of the
 * provider answers at once (F3-06, ADR 0165). The event waits in the outbox (ADR 0036) until this method returns:
 * a failure keeps it pending and the resubmission of the core offers it again, which is harmless because
 * {@link WebOrderSales#sell} stores each sale once.
 */
@Component
class WebOrderSaleListener {

    private final WebOrderSales sales;

    WebOrderSaleListener(WebOrderSales sales) {
        this.sales = sales;
    }

    /**
     * Stores the sale of the paid order inside the business of the event.
     *
     * @param paid the payment
     */
    @Async
    @TransactionalEventListener
    void on(WebOrderEvent.Paid paid) {
        TenantContext.runAs(paid.tenantId(), () -> sales.sell(paid.orderId()));
    }
}
