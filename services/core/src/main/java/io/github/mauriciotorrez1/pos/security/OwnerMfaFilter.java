package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Requires a second factor from the owner (ADR 0115): a request of a user whose current role is {@code owner}
 * and whose token was not issued after a TOTP check ({@code aal} other than {@code aal2}) is answered with
 * 403 {@code mfa_required} and audited. The role comes from {@code app_user}, so a manager promoted to owner
 * needs the factor on the next request. Other roles, and registers with a device credential, pass through.
 */
final class OwnerMfaFilter extends OncePerRequestFilter {

    /** The claim of Supabase Auth with the assurance level of the session. */
    static final String ASSURANCE_CLAIM = "aal";

    /** The assurance level of a session that passed a second factor. */
    static final String MULTI_FACTOR = "aal2";

    private final AccessDeniedAuditor auditor;

    OwnerMfaFilter(AccessDeniedAuditor auditor) {
        this.auditor = auditor;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication instanceof PosAuthentication user && user.user().role() == Role.OWNER
                && !MULTI_FACTOR.equals(user.getToken().getClaimAsString(ASSURANCE_CLAIM))) {
            auditor.record(user, request.getMethod(), null, "mfa_required");
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.getWriter().write("{\"error\":\"mfa_required\"}");
            return;
        }
        chain.doFilter(request, response);
    }
}
