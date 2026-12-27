package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.integrations.ApiKeyIdentity;
import io.github.mauriciotorrez1.pos.core.integrations.ApiKeys;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Authenticates a request that carries {@code Authorization: ApiKey <key>} (F4-10, ADR 0154). A valid key pins its
 * business for the rest of the request, so row-level security applies as for a person. An invalid, unknown or revoked
 * key is answered with 401, and a key over its allowance with 429; the key is never logged.
 */
final class ApiKeyFilter extends OncePerRequestFilter {

    /** The scheme of the {@code Authorization} header. */
    static final String SCHEME = "ApiKey ";
    /** The wait a refused program is told, in seconds: the length of a window of the limiter. */
    static final String RETRY_AFTER_SECONDS = "60";

    private final ApiKeys keys;
    private final AttemptLimiter limiter;

    ApiKeyFilter(ApiKeys keys, AttemptLimiter limiter) {
        this.keys = keys;
        this.limiter = limiter;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header == null || !header.regionMatches(true, 0, SCHEME, 0, SCHEME.length())) {
            chain.doFilter(request, response);
            return;
        }
        Optional<ApiKeyIdentity> key = keys.authenticate(header.substring(SCHEME.length()).strip());
        if (key.isEmpty()) {
            response.setHeader(HttpHeaders.WWW_AUTHENTICATE, "ApiKey");
            write(response, HttpServletResponse.SC_UNAUTHORIZED, "invalid_api_key");
            return;
        }
        if (!limiter.tryAcquire(key.get().keyId().toString())) {
            response.setHeader(HttpHeaders.RETRY_AFTER, RETRY_AFTER_SECONDS);
            write(response, 429, "rate_limited");
            return;
        }
        SecurityContextHolder.getContext().setAuthentication(new ApiKeyAuthentication(key.get()));
        TenantFromTokenFilter.runAs(key.get().tenantId(), request, response, chain);
    }

    private static void write(HttpServletResponse response, int status, String error) throws IOException {
        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write("{\"error\":\"" + error + "\"}");
    }
}
