package io.github.mauriciotorrez1.pos.core.repairs.photos;

import io.github.mauriciotorrez1.pos.events.CustomerErased;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Consumes {@link CustomerErased} after the erasure was committed, on its own thread, so a slow storage never delays the
 * erasure itself (ADR 0167). The event waits in the outbox (ADR 0036) until this method returns normally: if the storage
 * fails, the exception keeps it pending and the scheduler of the outbox offers it again.
 */
@Component
class RepairPhotoErasureListener {

    private final RepairPhotoEraser eraser;

    RepairPhotoErasureListener(RepairPhotoEraser eraser) {
        this.eraser = eraser;
    }

    /**
     * Erases the photos of the customer inside the business of the event.
     *
     * @param event the erased customer
     * @throws PhotoStorageUnavailableException if the files could not leave the bucket yet, to keep the event pending
     */
    @Async
    @TransactionalEventListener
    void on(CustomerErased event) {
        TenantContext.callAs(event.tenantId(), () -> eraser.erase(event));
    }
}
