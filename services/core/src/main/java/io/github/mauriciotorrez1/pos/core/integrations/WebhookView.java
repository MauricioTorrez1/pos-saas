package io.github.mauriciotorrez1.pos.core.integrations;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A webhook endpoint as the owner sees it: never its signing secret.
 *
 * @param id                  the endpoint
 * @param url                 where the events go
 * @param description         a note of the owner, or {@code null}
 * @param events              the ids of the events it receives
 * @param enabled             whether it receives events
 * @param disabledReason      {@code too_many_failures} when the core turned it off, or {@code null}
 * @param consecutiveFailures failed attempts in a row since the last success
 * @param createdAt           when it was created
 * @param updatedAt           when it last changed
 */
public record WebhookView(UUID id, String url, String description, List<String> events, boolean enabled, String disabledReason,
                          int consecutiveFailures, Instant createdAt, Instant updatedAt) {
}
