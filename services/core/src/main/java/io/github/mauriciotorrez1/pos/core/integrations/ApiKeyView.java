package io.github.mauriciotorrez1.pos.core.integrations;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * An API key as the owner sees it in the list: never the key itself, only its prefix.
 *
 * @param id         the key
 * @param name       what the owner called it, such as «Tienda en línea»
 * @param prefix     the first characters of the key
 * @param scopes     the ids of what it may read
 * @param createdAt  when it was created
 * @param lastUsedAt when it was last used, to the minute, or {@code null} if never
 * @param revokedAt  when it was revoked, or {@code null} while it works
 */
public record ApiKeyView(UUID id, String name, String prefix, List<String> scopes, Instant createdAt, Instant lastUsedAt,
                         Instant revokedAt) {
}
