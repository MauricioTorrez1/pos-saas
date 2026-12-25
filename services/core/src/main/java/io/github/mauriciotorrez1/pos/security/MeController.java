package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Tells the caller who the core thinks it is: ids and the role, never names or emails. The role is the one
 * stored in {@code app_user}, so the panel and the register see the same role the authorization uses (ADR 0042).
 */
@RestController
class MeController {

    /**
     * Describes the authenticated caller.
     *
     * @param authentication the validated token, enriched with the user when one matches
     * @return the token subject, the tenant pinned for this request, and the role of the user
     *         (null when the token matches no active user of the business)
     */
    @GetMapping("/me")
    Me me(Authentication authentication) {
        UUID tenant = TenantContext.current().orElseThrow(() -> new IllegalStateException("No tenant pinned"));
        Jwt jwt = ((JwtAuthenticationToken) authentication).getToken();
        if (!(authentication instanceof PosAuthentication known)) {
            return new Me(jwt.getSubject(), tenant, null, null, List.of());
        }
        List<String> permissions = known.user().permissions().stream().map(Permission::id).toList();
        return new Me(jwt.getSubject(), tenant, known.user().role().value(), known.user().customRoleId(), permissions);
    }

    /**
     * Response of {@code GET /me}.
     *
     * @param subject  the Supabase user id ({@code sub})
     * @param tenantId the business of the caller
     * @param role         {@code owner}, {@code manager} or {@code cashier} (the base of a custom role); null when the
     *                     caller has no active user
     * @param customRoleId the custom role of the caller, or null (ADR 0142)
     * @param permissions  the ids of what the caller may do now, empty when it has no active user
     */
    record Me(String subject, UUID tenantId, String role, UUID customRoleId, List<String> permissions) {
    }
}
