package io.github.mauriciotorrez1.pos.events;

import java.util.UUID;

/**
 * A register uploaded a batch and the core stored at least one of its operations. It is an in-process signal, not an
 * outbox event: whoever listens only learns that the business has new data to look at, and loses nothing if it is
 * missed, because the next batch sends it again (ADR 0146).
 *
 * @param tenantId the business whose register uploaded
 */
public record RegisterDataReceived(UUID tenantId) {
}
