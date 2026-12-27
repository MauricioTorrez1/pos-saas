package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.identity.DeviceCredentialService;
import io.github.mauriciotorrez1.pos.core.integrations.ApiKeys;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import jakarta.servlet.DispatcherType;
import java.time.Clock;
import java.time.Duration;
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
 * decides what it may call (ADR 0042). The one issuer is Supabase Auth (ADR 0118, ADR 0125), and an owner must
 * prove a second factor on every request.
 */
@Configuration(proxyBeanMethods = false)
@Import({MeController.class, SupabaseJwtConfiguration.class})
public class SecurityConfiguration {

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
     * @param apiKeys       where the API key of a program of the business is checked (ADR 0154)
     * @param clock         the clock of the limiter of the API keys
     * @param callsPerMinute how many calls one API key may make each minute
     * @param provider      the identity provider of this deployment; only {@code supabase} is accepted
     * @return the chain applied to every request
     * @throws Exception if the chain cannot be built
     */
    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http, UserDirectory directory, DeviceCredentialService devices,
                                    EndpointAuthorizationManager authorization, AuditLog auditLog,
                                    TransactionTemplate transaction, ApiKeys apiKeys, Clock clock,
                                    @Value("${core.public-api.calls-per-minute:120}") int callsPerMinute,
                                    @Value("${core.auth.provider:supabase}") String provider) throws Exception {
        requireSupabase(provider);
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
                .addFilterAfter(new DeviceCredentialFilter(devices), UserRoleFilter.class)
                .addFilterAfter(new ApiKeyFilter(apiKeys, new AttemptLimiter(callsPerMinute, Duration.ofMinutes(1), clock)),
                        DeviceCredentialFilter.class)
                .addFilterAfter(new OwnerMfaFilter(new AccessDeniedAuditor(auditLog, transaction)), UserRoleFilter.class);
        return http.build();
    }

    /**
     * Refuses any identity provider but Supabase. Keycloak left in AUTH-08 (ADR 0125): an old
     * {@code CORE_AUTH_PROVIDER=keycloak}, or a typo, stops the core instead of starting it with an issuer nobody runs.
     *
     * @param provider the value of {@code core.auth.provider}
     * @throws IllegalStateException if it is not {@code supabase}
     */
    static void requireSupabase(String provider) {
        if (!SupabaseJwtConfiguration.PROVIDER.equals(provider)) {
            throw new IllegalStateException("core.auth.provider must be supabase, not '" + provider + "'");
        }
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
