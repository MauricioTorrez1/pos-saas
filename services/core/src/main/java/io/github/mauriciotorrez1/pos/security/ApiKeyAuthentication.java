package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.integrations.ApiKeyIdentity;
import java.util.List;
import org.springframework.security.authentication.AbstractAuthenticationToken;

/** A program of a business that proved itself with an API key (ADR 0154). It holds scopes, never permissions of a person. */
final class ApiKeyAuthentication extends AbstractAuthenticationToken {

    private static final long serialVersionUID = 1L;

    private final transient ApiKeyIdentity key;

    ApiKeyAuthentication(ApiKeyIdentity key) {
        super(List.of());
        this.key = key;
        setAuthenticated(true);
    }

    @Override
    public Object getCredentials() {
        // The key is never kept after it was checked.
        return null;
    }

    @Override
    public Object getPrincipal() {
        return key;
    }

    ApiKeyIdentity key() {
        return key;
    }
}
