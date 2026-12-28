package io.github.mauriciotorrez1.pos.events;

import java.util.UUID;

/**
 * The personal data of a customer was erased at the request of the person (LFPDPPP, cancellation right). It is published in
 * the transaction of the erasure, so the outbox keeps it until every module that holds data of that customer erased its
 * part (ADR 0167): today the photos of its repair orders. It carries ids only.
 *
 * @param eventId       unique id of this event (UUIDv7), for idempotent consumers
 * @param tenantId      the business of the customer
 * @param customerId    the erased customer
 * @param erasedBy      who erased it: the owner in the panel, or whoever was signed in at the register
 * @param schemaVersion version of this event's shape
 */
public record CustomerErased(UUID eventId, UUID tenantId, UUID customerId, UUID erasedBy, int schemaVersion)
        implements BusinessEvent {

    /** Current version of the shape. */
    public static final int SCHEMA_VERSION = 1;

    /**
     * Creates the event for an erasure.
     *
     * @param eventId    unique id of the event
     * @param tenantId   the business
     * @param customerId the customer
     * @param erasedBy   who erased it
     * @return the event with the current schema version
     */
    public static CustomerErased of(UUID eventId, UUID tenantId, UUID customerId, UUID erasedBy) {
        return new CustomerErased(eventId, tenantId, customerId, erasedBy, SCHEMA_VERSION);
    }
}
