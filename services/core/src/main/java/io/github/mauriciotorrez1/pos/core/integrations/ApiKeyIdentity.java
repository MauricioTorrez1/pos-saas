package io.github.mauriciotorrez1.pos.core.integrations;

import java.util.Set;
import java.util.UUID;

/**
 * A program that proved itself with a valid API key.
 *
 * @param keyId    the key
 * @param tenantId the business of the key
 * @param scopes   what it may read
 */
public record ApiKeyIdentity(UUID keyId, UUID tenantId, Set<ApiScope> scopes) {

    /** Copies the scopes, so the identity cannot change after it was checked. */
    public ApiKeyIdentity {
        scopes = Set.copyOf(scopes);
    }

    /**
     * Tells whether the key holds a scope.
     *
     * @param scope the scope an endpoint asks for
     * @return {@code true} if the key may use it
     */
    public boolean can(ApiScope scope) {
        return scopes.contains(scope);
    }
}
