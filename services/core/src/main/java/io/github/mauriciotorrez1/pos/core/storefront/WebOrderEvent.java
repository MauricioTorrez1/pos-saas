package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.events.BusinessEvent;
import java.time.Instant;
import java.util.UUID;

/**
 * What happens to an order of the public storefront (F3-03, F3-04, ADR 0162), published inside the transaction that
 * made it happen. The sale of a paid order (F3-06) listens to {@link Paid}.
 *
 * <pre>
 *   awaiting_payment ──paid──▶ paid      (Paid; reservations keep holding the stock)
 *          │
 *          ├──expires──▶ expired         (Expired; reservations released as 'expired')
 *          └──owner────▶ cancelled       (Cancelled; reservations released as 'cancelled')
 * </pre>
 */
public sealed interface WebOrderEvent extends BusinessEvent {

    /** The schema version of every web order event. */
    int SCHEMA_VERSION = 1;

    /**
     * Returns the order.
     *
     * @return its id
     */
    UUID orderId();

    /**
     * An order was placed and its stock reserved until {@code expiresAt}.
     *
     * @param eventId the unique id of the event
     * @param tenantId the business
     * @param schemaVersion {@link #SCHEMA_VERSION}
     * @param orderId the order
     * @param totalCents what the buyer must pay, in cents
     * @param expiresAt when the reservation lapses unless paid
     */
    record Placed(UUID eventId, UUID tenantId, int schemaVersion, UUID orderId, long totalCents, Instant expiresAt)
            implements WebOrderEvent {
    }

    /**
     * An order was paid before it expired. Its reservations keep holding the stock until its sale takes it over.
     *
     * @param eventId the unique id of the event
     * @param tenantId the business
     * @param schemaVersion {@link #SCHEMA_VERSION}
     * @param orderId the order
     * @param paymentReference the reference of the payment at its provider
     * @param paidAt when the payment was confirmed
     */
    record Paid(UUID eventId, UUID tenantId, int schemaVersion, UUID orderId, String paymentReference, Instant paidAt)
            implements WebOrderEvent {
    }

    /**
     * An order was not paid in time; its reservations were released.
     *
     * @param eventId the unique id of the event
     * @param tenantId the business
     * @param schemaVersion {@link #SCHEMA_VERSION}
     * @param orderId the order
     * @param expiredAt when the sweep closed it
     */
    record Expired(UUID eventId, UUID tenantId, int schemaVersion, UUID orderId, Instant expiredAt)
            implements WebOrderEvent {
    }

    /**
     * The owner cancelled an order awaiting payment; its reservations were released.
     *
     * @param eventId the unique id of the event
     * @param tenantId the business
     * @param schemaVersion {@link #SCHEMA_VERSION}
     * @param orderId the order
     * @param actorId the user who cancelled it
     * @param cancelledAt when
     */
    record Cancelled(UUID eventId, UUID tenantId, int schemaVersion, UUID orderId, UUID actorId, Instant cancelledAt)
            implements WebOrderEvent {
    }
}
