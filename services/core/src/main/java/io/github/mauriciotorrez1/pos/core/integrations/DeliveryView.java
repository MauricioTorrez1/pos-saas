package io.github.mauriciotorrez1.pos.core.integrations;

import java.time.Instant;
import java.util.UUID;

/**
 * One line of the delivery log of an endpoint.
 *
 * @param id             the delivery
 * @param eventId        the event, the same in every delivery of it ({@code Pos-Webhook-Id})
 * @param eventType      such as {@code sale.completed}
 * @param status         {@code pending}, {@code succeeded} or {@code failed}
 * @param attempts       how many times it was sent
 * @param lastStatusCode what the receiver answered last, or {@code null}
 * @param lastError      why there was no answer, such as {@code timeout}, or {@code null}
 * @param lastAttemptAt  when it was last sent, or {@code null}
 * @param nextAttemptAt  when it is sent again, or {@code null} once it is done
 * @param deliveredAt    when the receiver took it, or {@code null}
 * @param createdAt      when the event happened
 */
public record DeliveryView(UUID id, UUID eventId, String eventType, String status, int attempts, Integer lastStatusCode,
                           String lastError, Instant lastAttemptAt, Instant nextAttemptAt, Instant deliveredAt,
                           Instant createdAt) {
}
