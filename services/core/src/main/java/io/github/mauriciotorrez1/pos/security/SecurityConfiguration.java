package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.identity.DeviceCredentialService;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import jakarta.servlet.DispatcherType;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Makes the core an OAuth2 resource server (ADR 0039): every request needs a valid JWT except the
 * health probe, the tenant of the token is pinned for the whole request, and the role of the user
 * decides what it may call (ADR 0042). {@code core.auth.provider} picks the one issuer trusted by this
 * deployment: {@code supabase} (the default: local, CI and production, ADR 0118, ADR 0125) or {@code keycloak} (until AUTH-08),
 * which also requires a second factor from the owner.
 */
@Configuration(proxyBeanMethods = false)
@Import({MeController.class, SupabaseJwtConfiguration.class})
public class SecurityConfiguration {

    /** Value of {@code core.auth.provider} that keeps the old Keycloak realm, until the panel leaves it (AUTH-08). */
    static final String KEYCLOAK = "keycloak";

    /**
     * Builds the filter chain of the API: stateless, bearer tokens only, tenant taken from the token
     * and every request checked against the endpoint table.
     *
     * @param http          the Spring Security builder
     * @param directory     where the user of a token is looked up
     * @param devices       where the device credential of a register is checked
     * @param authorization the manager that applies the endpoint table
     * @param auditLog      where a denied owner without a second factor is recorded
     * @param transaction   the transaction template of the application
     * @param provider      the identity provider of this deployment, {@code keycloak} or {@code supabase}
     * @return the chain applied to every request
     * @throws Exception if the chain cannot be built
     */
    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http, UserDirectory directory, DeviceCredentialService devices,
                                    EndpointAuthorizationManager authorization, AuditLog auditLog,
                                    TransactionTemplate transaction,
                                    @Value("${core.auth.provider:supabase}") String provider) throws Exception {
        if (!KEYCLOAK.equals(provider) && !SupabaseJwtConfiguration.PROVIDER.equals(provider)) {
            // A typo must not fall back to another issuer silently.
            throw new IllegalStateException("core.auth.provider must be keycloak or supabase, not '" + provider + "'");
        }
        http
                // No cookies and no sessions: a browser never attaches a bearer token on its own, so CSRF does not apply.
                .csrf(csrf -> csrf.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(requests -> requests
                        // The error page of a 404 or a 400 is a second dispatch of the same request, already authorized once.
                        .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                        .requestMatchers(HttpMethod.GET, "/actuator/health", "/actuator/health/**").permitAll()
                        .anyRequest().access(authorization))
                .oauth2ResourceServer(oauth2 -> oauth2.jwt(Customizer.withDefaults()))
                .addFilterAfter(new TenantFromTokenFilter(), BearerTokenAuthenticationFilter.class)
                .addFilterAfter(new UserRoleFilter(directory), TenantFromTokenFilter.class)
                .addFilterAfter(new DeviceCredentialFilter(devices), UserRoleFilter.class);
        if (SupabaseJwtConfiguration.PROVIDER.equals(provider)) {
            // Keycloak tokens have no aal claim; only Supabase sessions can prove a second factor.
            http.addFilterAfter(new OwnerMfaFilter(new AccessDeniedAuditor(auditLog, transaction)), UserRoleFilter.class);
        }
        return http.build();
    }

    /**
     * Creates the manager that applies {@link EndpointPermissions#RULES} plus any rule that another
     * part of the application, or a test, registers as a bean.
     *
     * @param extraRules the additional rules, if any
     * @param auditLog   where denials are recorded
     * @param transaction the transaction template of the application
     * @return the manager
     */
    @Bean
    EndpointAuthorizationManager endpointAuthorizationManager(ObjectProvider<EndpointRule> extraRules, AuditLog auditLog,
                                                              TransactionTemplate transaction) {
        List<EndpointRule> rules = new ArrayList<>(EndpointPermissions.RULES);
        extraRules.orderedStream().forEach(rules::add);
        return new EndpointAuthorizationManager(rules, new AccessDeniedAuditor(auditLog, transaction));
    }
}
