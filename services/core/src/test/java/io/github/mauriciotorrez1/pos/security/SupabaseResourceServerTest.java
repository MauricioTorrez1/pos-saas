package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The core with {@code core.auth.provider=supabase} (AUTH-03, ADR 0118), against tokens signed here with ES256 the
 * way Supabase Auth signs them, and a local JWKS endpoint in place of {@code <issuer>/.well-known/jwks.json}.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class SupabaseResourceServerTest {

    private static final ECKey SIGNING_KEY = newKey("supabase-test-key");
    private static final ECKey UNKNOWN_KEY = newKey("not-in-the-jwks");
    private static final HttpServer JWKS_SERVER = startJwksServer();
    private static final String ISSUER = "http://localhost:" + JWKS_SERVER.getAddress().getPort() + "/auth/v1";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private UUID tenant;

    @DynamicPropertySource
    static void supabaseIssuer(DynamicPropertyRegistry registry) {
        registry.add("core.auth.provider", () -> "supabase");
        registry.add("core.auth.issuer-uri", () -> ISSUER);
    }

    @AfterAll
    static void stopJwksServer() {
        JWKS_SERVER.stop(0);
    }

    @BeforeEach
    void seedBusiness() {
        tenant = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, ?)", tenant, "Business " + tenant);
        admin.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, ?, 'MAIN', 'Main branch')", Uuid7.next(), tenant);
    }

    @Test
    void aValidTokenOfACashierReachesTheApiWithItsBusinessAndRole() throws Exception {
        String subject = person("cashier");

        MockHttpServletResponse response = me(token(claims(subject, "aal1")));

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getContentAsString()).contains(tenant.toString()).contains("\"role\":\"cashier\"");
    }

    @Test
    void aTokenOfAnotherIssuerIsRejected() throws Exception {
        String subject = person("cashier");

        assertThat(me(token(claims(subject, "aal1", c -> c.issuer("https://other.supabase.co/auth/v1")))).getStatus()).isEqualTo(401);
    }

    @Test
    void anExpiredTokenIsRejectedBeyondTheClockSkew() throws Exception {
        String subject = person("cashier");
        Instant twoMinutesAgo = Instant.now().minusSeconds(120);

        assertThat(me(token(claims(subject, "aal1", c -> c.issueTime(Date.from(twoMinutesAgo.minusSeconds(600))).expirationTime(Date.from(twoMinutesAgo))))).getStatus()).isEqualTo(401);
    }

    @Test
    void aTokenJustPastItsExpiryIsAcceptedWithinTheClockSkew() throws Exception {
        String subject = person("cashier");
        Instant tenSecondsAgo = Instant.now().minusSeconds(10);

        assertThat(me(token(claims(subject, "aal1", c -> c.issueTime(Date.from(tenSecondsAgo.minusSeconds(600))).expirationTime(Date.from(tenSecondsAgo))))).getStatus()).isEqualTo(200);
    }

    @Test
    void aTokenWithoutExpiryIsRejected() throws Exception {
        String subject = person("cashier");

        assertThat(me(token(claims(subject, "aal1", c -> c.expirationTime(null)))).getStatus()).isEqualTo(401);
    }

    @Test
    void aTokenForAnotherAudienceOrRoleIsRejected() throws Exception {
        String subject = person("cashier");

        assertThat(me(token(claims(subject, "aal1", c -> c.audience("anon")))).getStatus()).isEqualTo(401);
        assertThat(me(token(claims(subject, "aal1", c -> c.claim("role", "service_role")))).getStatus()).isEqualTo(401);
    }

    @Test
    void aTokenSignedWithAKeyOutsideTheJwksOrWithHs256IsRejected() throws Exception {
        String subject = person("cashier");
        JWTClaimsSet claims = claims(subject, "aal1");

        assertThat(me(sign(claims, UNKNOWN_KEY)).getStatus()).isEqualTo(401);
        SignedJWT hs256 = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
        hs256.sign(new MACSigner("a-shared-secret-of-at-least-thirty-two-bytes".getBytes(StandardCharsets.UTF_8)));
        assertThat(me(hs256.serialize()).getStatus()).isEqualTo(401);
    }

    @Test
    void aValidTokenWithoutTenantIsForbidden() throws Exception {
        String subject = person("cashier");

        MockHttpServletResponse response = me(token(claims(subject, "aal1", c -> c.claim("tenant_id", null))));

        assertThat(response.getStatus()).isEqualTo(403);
        assertThat(response.getContentAsString()).contains("tenant_required");
    }

    @Test
    void anOwnerWithoutASecondFactorIsForbiddenAndAudited() throws Exception {
        String subject = person("owner");

        MockHttpServletResponse response = me(token(claims(subject, "aal1")));

        assertThat(response.getStatus()).isEqualTo(403);
        assertThat(response.getContentAsString()).contains("mfa_required");
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'access.denied' AND new_value ->> 'reason' = 'mfa_required'
                """, Long.class, tenant)).isOne();
    }

    @Test
    void anOwnerWithASecondFactorReachesTheApi() throws Exception {
        String subject = person("owner");

        MockHttpServletResponse response = me(token(claims(subject, "aal2")));

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getContentAsString()).contains("\"role\":\"owner\"");
    }

    @Test
    void theDeviceCredentialOfARegisterStillPassesAuthentication() throws Exception {
        UUID register = Uuid7.next();
        String credential = DeviceFixtures.enroll(admin, tenant, register);
        String emptyBatch = "{\"registerId\":\"" + register + "\",\"operations\":[]}";

        int withCredential = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                .contentType(MediaType.APPLICATION_JSON).content(emptyBatch)).andReturn().getResponse().getStatus();
        int withoutCredential = mvc.perform(post("/sync/push")
                .contentType(MediaType.APPLICATION_JSON).content(emptyBatch)).andReturn().getResponse().getStatus();

        // An empty batch is invalid (400), which the core only says after it accepted the credential.
        assertThat(withCredential).isEqualTo(400);
        assertThat(withoutCredential).isEqualTo(401);
    }

    private MockHttpServletResponse me(String token) throws Exception {
        return mvc.perform(get("/me").header("Authorization", "Bearer " + token)).andReturn().getResponse();
    }

    /** Creates an active user of the business whose Supabase account id is the subject of its tokens. */
    private String person(String role) {
        String subject = UUID.randomUUID().toString();
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?)",
                Uuid7.next(), tenant, role, role, subject);
        return subject;
    }

    private JWTClaimsSet claims(String subject, String assurance) {
        return claims(subject, assurance, builder -> { });
    }

    /** The claims of a Supabase access token after the token hook (V32), with one change applied. */
    private JWTClaimsSet claims(String subject, String assurance, Consumer<JWTClaimsSet.Builder> change) {
        Instant now = Instant.now();
        JWTClaimsSet.Builder builder = new JWTClaimsSet.Builder()
                .issuer(ISSUER)
                .audience("authenticated")
                .subject(subject)
                .issueTime(Date.from(now))
                .expirationTime(Date.from(now.plusSeconds(600)))
                .claim("role", "authenticated")
                .claim("aal", assurance)
                .claim("session_id", UUID.randomUUID().toString())
                .claim("email", "persona@example.com")
                .claim("is_anonymous", false)
                .claim("amr", List.of())
                .claim("tenant_id", tenant.toString());
        change.accept(builder);
        return builder.build();
    }

    private static String token(JWTClaimsSet claims) throws JOSEException {
        return sign(claims, SIGNING_KEY);
    }

    private static String sign(JWTClaimsSet claims, ECKey key) throws JOSEException {
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.ES256).keyID(key.getKeyID()).build(), claims);
        jwt.sign(new ECDSASigner(key));
        return jwt.serialize();
    }

    private static ECKey newKey(String keyId) {
        try {
            return new ECKeyGenerator(Curve.P_256).keyID(keyId).generate();
        } catch (JOSEException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Serves only the public half of the signing key, like Supabase's JWKS endpoint. */
    private static HttpServer startJwksServer() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
            byte[] body = new JWKSet(SIGNING_KEY.toPublicJWK()).toString().getBytes(StandardCharsets.UTF_8);
            server.createContext("/auth/v1/.well-known/jwks.json", exchange -> {
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body);
                }
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }
}
