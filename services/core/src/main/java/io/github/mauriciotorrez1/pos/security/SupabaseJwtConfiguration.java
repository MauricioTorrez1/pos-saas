package io.github.mauriciotorrez1.pos.security;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimNames;
import org.springframework.security.oauth2.jwt.JwtClaimValidator;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtIssuerValidator;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

/**
 * Validates the access tokens of Supabase Auth (ADR 0115, ADR 0118) when {@code core.auth.provider} is
 * {@code supabase}. Only one issuer is trusted per deployment: with this decoder in place Spring Boot's
 * Keycloak decoder is not created, so a Keycloak token is rejected and the other way round.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "core.auth.provider", havingValue = SupabaseJwtConfiguration.PROVIDER)
class SupabaseJwtConfiguration {

    /** Value of {@code core.auth.provider} that selects Supabase Auth. */
    static final String PROVIDER = "supabase";

    /** Audience and database role of a signed-in user of Supabase. */
    static final String AUTHENTICATED = "authenticated";

    private static final Logger LOG = LoggerFactory.getLogger(SupabaseJwtConfiguration.class);

    /**
     * Builds the decoder of Supabase tokens: ES256 only, keys from the JWKS of the issuer (fetched on the first
     * token and cached), and the issuer, audience, role and lifetime checked on every token.
     *
     * @param issuer    the issuer, {@code https://<project ref>.supabase.co/auth/v1}; blank rejects every token
     * @param jwkSetUri where the keys are read; blank means {@code <issuer>/.well-known/jwks.json}, as on Supabase.
     *                  Only a test or a container whose issuer is not reachable at its own name sets it.
     * @param clockSkew how far the clocks of Supabase and the core may drift
     * @return the decoder used by the resource server
     */
    @Bean
    JwtDecoder supabaseJwtDecoder(@Value("${core.auth.issuer-uri:}") String issuer,
                                  @Value("${core.auth.jwk-set-uri:}") String jwkSetUri,
                                  @Value("${core.auth.clock-skew:30s}") Duration clockSkew) {
        if (issuer.isBlank()) {
            // Fail closed but keep running: the registers still sync with their device credential (ADR 0054).
            LOG.error("core.auth.provider is supabase but CORE_OIDC_ISSUER_URI is empty: every bearer token is rejected");
            return token -> {
                throw new BadJwtException("No Supabase issuer is configured");
            };
        }
        String normalizedIssuer = issuer.endsWith("/") ? issuer.substring(0, issuer.length() - 1) : issuer;
        String keys = jwkSetUri.isBlank() ? normalizedIssuer + "/.well-known/jwks.json" : jwkSetUri;
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSetUri(keys)
                .jwsAlgorithm(SignatureAlgorithm.ES256)
                .build();
        decoder.setJwtValidator(validator(normalizedIssuer, clockSkew));
        return decoder;
    }

    /**
     * Combines every check a Supabase access token must pass.
     *
     * @param issuer    the exact issuer expected in {@code iss}
     * @param clockSkew the tolerance on {@code exp} and {@code nbf}
     * @return the validator
     */
    static OAuth2TokenValidator<Jwt> validator(String issuer, Duration clockSkew) {
        return new DelegatingOAuth2TokenValidator<>(List.of(
                new JwtClaimValidator<Instant>(JwtClaimNames.EXP, Objects::nonNull),
                new JwtTimestampValidator(clockSkew),
                new JwtIssuerValidator(issuer),
                new JwtClaimValidator<List<String>>(JwtClaimNames.AUD, audience -> audience != null && audience.contains(AUTHENTICATED)),
                new JwtClaimValidator<String>("role", AUTHENTICATED::equals)));
    }
}
