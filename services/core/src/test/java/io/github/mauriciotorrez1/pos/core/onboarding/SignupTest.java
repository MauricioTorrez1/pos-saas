package io.github.mauriciotorrez1.pos.core.onboarding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.FakeIdentityProviderConfiguration;
import io.github.mauriciotorrez1.pos.security.FakeIdentityProviderConfiguration.FakeIdentityProvider;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The public sign-up through the real HTTP layer, with no session, a real PostgreSQL with row-level security and an
 * in-memory identity provider (F4-01, ADR 0156): it creates everything a business needs in one go, a retry creates
 * nothing twice and sends no second e-mail, a failure leaves nothing behind and deletes the account, a taken slug sends
 * no e-mail at all, and the bot check and the limits apply.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import({PostgresTestConfiguration.class, FakeIdentityProviderConfiguration.class})
class SignupTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private FakeIdentityProvider provider;

    @Test
    void aSignUpCreatesTheBusinessItsMainBranchItsOwnerTheLinkTheFreePlanAndTheSetupOfItsType() throws Exception {
        UUID key = Uuid7.next();
        String slug = newSlug("heladeria");
        String email = newEmail();

        MockHttpServletResponse created = signUp(key, body("Rosa Torres", email, "Heladería La Michoacana", slug, "tor850101ab1", "ice_cream"));

        assertThat(created.getStatus()).isEqualTo(201);
        assertThat(created.getHeader("Cache-Control")).contains("no-store");
        JsonNode answer = JSON.readTree(created.getContentAsString());
        assertThat(answer.get("tenantId").asString()).isEqualTo(key.toString());
        assertThat(answer.get("slug").asString()).isEqualTo(slug);
        Map<String, Object> tenant = admin.queryForMap("SELECT name, slug, rfc, business_type FROM tenant WHERE id = ?", key);
        assertThat(tenant).containsEntry("name", "Heladería La Michoacana").containsEntry("slug", slug)
                .containsEntry("rfc", "TOR850101AB1").containsEntry("business_type", "ice_cream");
        assertThat(admin.queryForList("SELECT code FROM branch WHERE tenant_id = ? AND is_main", String.class, key)).containsExactly("MATRIZ");
        UUID account = provider.accountOf(email);
        Map<String, Object> owner = admin.queryForMap("SELECT id, role, idp_subject, display_name FROM app_user WHERE tenant_id = ?", key);
        assertThat(owner).containsEntry("role", "owner").containsEntry("idp_subject", account.toString())
                .containsEntry("display_name", "Rosa Torres");
        assertThat(admin.queryForObject("SELECT app_user_id FROM auth_identity WHERE auth_user_id = ?", UUID.class, account))
                .isEqualTo(owner.get("id"));
        assertThat(admin.queryForObject("SELECT plan FROM tenant_plan WHERE tenant_id = ?", String.class, key)).isEqualTo("free");
        assertThat(admin.queryForObject("SELECT business_type FROM tenant_setup WHERE tenant_id = ?", String.class, key)).isEqualTo("ice_cream");
        assertThat(admin.queryForObject("SELECT 'recipes' = ANY (modules) FROM tenant_setup WHERE tenant_id = ?", Boolean.class, key)).isTrue();
        assertThat(admin.queryForObject("SELECT min_margin_bp FROM pricing_setting WHERE tenant_id = ?", Integer.class, key)).isEqualTo(3000);
        assertThat(admin.queryForObject("SELECT count(*) FROM register WHERE tenant_id = ?", Integer.class, key)).isZero();
        List<String> audit = admin.queryForList("SELECT action FROM audit_log WHERE tenant_id = ? ORDER BY action", String.class, key);
        assertThat(audit).containsExactly("business.setup_applied", "tenant.signed_up");
        assertThat(admin.queryForObject("SELECT string_agg(new_value::text, ' ') FROM audit_log WHERE tenant_id = ?", String.class, key))
                .doesNotContain(email);
        assertThat(provider.invitationsTo(email)).isEqualTo(1);
    }

    @Test
    void aRetryWithTheSameKeyFindsTheSameBusinessAndSendsNoSecondEmail() throws Exception {
        UUID key = Uuid7.next();
        String slug = newSlug("ferre");
        String email = newEmail();
        ObjectNode filled = body("Mauricio", email, "Ferretería Torres", slug, null, "hardware");

        assertThat(signUp(key, filled).getStatus()).isEqualTo(201);
        assertThat(signUp(key, filled).getStatus()).isEqualTo(200);
        MockHttpServletResponse otherSlug = signUp(key, body("Mauricio", email, "Ferretería Torres", newSlug("otra"), null, "hardware"));

        assertThat(otherSlug.getStatus()).isEqualTo(409);
        assertThat(codeOf(otherSlug)).isEqualTo("idempotency_conflict");
        assertThat(provider.invitationsTo(email)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM tenant WHERE id = ?", Integer.class, key)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM app_user WHERE tenant_id = ?", Integer.class, key)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM branch WHERE tenant_id = ?", Integer.class, key)).isEqualTo(1);
    }

    @Test
    void aTakenSlugIsRefusedBeforeAnyEmailGoesOut() throws Exception {
        String slug = newSlug("repetido");
        assertThat(signUp(Uuid7.next(), body("Ana", newEmail(), "Primera", slug, null, "other")).getStatus()).isEqualTo(201);
        String second = newEmail();

        MockHttpServletResponse taken = signUp(Uuid7.next(), body("Beto", second, "Segunda", slug, null, "other"));

        assertThat(taken.getStatus()).isEqualTo(409);
        assertThat(codeOf(taken)).isEqualTo("slug_taken");
        assertThat(provider.invitationsTo(second)).isZero();
    }

    @Test
    void aSignedInPersonOfAnotherBusinessSignsUpTheNewBusinessAndATakenSlugStillSendsNoEmail() throws Exception {
        UUID stranger = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otro negocio')", stranger);
        String subject = "cashier-" + stranger;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, 'Cajero', 'cashier', ?)",
                Uuid7.next(), stranger, subject);
        RequestPostProcessor session = jwt().jwt(token -> token.subject(subject).claim("tenant_id", stranger.toString()));
        String slug = newSlug("con-sesion");
        UUID key = Uuid7.next();

        MockHttpServletResponse created = post(key.toString(), solved(body("Ana", newEmail(), "Nuevo", slug, null, "other")), session);
        String second = newEmail();
        MockHttpServletResponse taken = post(Uuid7.next().toString(), solved(body("Beto", second, "Repetido", slug, null, "other")), session);

        assertThat(created.getStatus()).as(created.getContentAsString()).isEqualTo(201);
        assertThat(admin.queryForObject("SELECT slug FROM tenant WHERE id = ?", String.class, key)).isEqualTo(slug);
        assertThat(taken.getStatus()).as(taken.getContentAsString()).isEqualTo(409);
        assertThat(codeOf(taken)).isEqualTo("slug_taken");
        assertThat(provider.invitationsTo(second)).as("the slug of another business is seen even with a session").isZero();
    }

    @Test
    void aFailureInsideTheTransactionLeavesNothingBehindAndDeletesTheAccount() throws Exception {
        UUID key = Uuid7.next();
        String email = newEmail();
        // Breaks the last write of the sign-up (the setup row) for this one business only.
        admin.execute("""
                CREATE OR REPLACE FUNCTION test_break_signup() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.ticket_header LIKE 'Negocio roto%' THEN RAISE EXCEPTION 'broken on purpose'; END IF;
                    RETURN NEW;
                END $$""");
        admin.execute("CREATE TRIGGER test_break_signup BEFORE INSERT ON tenant_setup FOR EACH ROW EXECUTE FUNCTION test_break_signup()");
        try {
            // No handler turns the broken write into an answer, so MockMvc throws what the servlet would answer with 500.
            assertThatThrownBy(() -> signUp(key, body("Ana", email, "Negocio roto", newSlug("roto"), null, "other")))
                    .hasStackTraceContaining("broken on purpose");
        } finally {
            admin.execute("DROP TRIGGER test_break_signup ON tenant_setup");
            admin.execute("DROP FUNCTION test_break_signup()");
        }
        for (String table : List.of("tenant_plan", "branch", "app_user", "auth_identity", "audit_log")) {
            assertThat(admin.queryForObject("SELECT count(*) FROM " + table + " WHERE tenant_id = ?", Integer.class, key))
                    .as(table).isZero();
        }
        assertThat(admin.queryForObject("SELECT count(*) FROM tenant WHERE id = ?", Integer.class, key)).isZero();
        assertThat(provider.invitationsTo(email)).isEqualTo(1);
        assertThat(provider.hasAccount(email)).as("the account was deleted").isFalse();
    }

    @Test
    void anAddressWithAnAccountIsToldToSignInAndTooManyAttemptsAreRefused() throws Exception {
        String email = newEmail();
        assertThat(signUp(Uuid7.next(), body("Ana", email, "Uno", newSlug("uno"), null, "other")).getStatus()).isEqualTo(201);

        MockHttpServletResponse exists = signUp(Uuid7.next(), body("Ana", email, "Dos", newSlug("dos"), null, "other"));
        signUp(Uuid7.next(), body("Ana", email, "Tres", newSlug("tres"), null, "other"));
        MockHttpServletResponse limited = signUp(Uuid7.next(), body("Ana", email, "Cuatro", newSlug("cuatro"), null, "other"));

        assertThat(exists.getStatus()).isEqualTo(409);
        assertThat(codeOf(exists)).isEqualTo("account_exists");
        assertThat(limited.getStatus()).isEqualTo(429);
        assertThat(codeOf(limited)).isEqualTo("too_many_attempts");
    }

    @Test
    void theBotCheckAndTheFieldsAreCheckedBeforeAnythingHappens() throws Exception {
        String email = newEmail();
        ObjectNode unsolved = solved(body("Ana", email, "Negocio", newSlug("bot"), null, "other"));
        unsolved.put("solution", "not-a-nonce");
        ObjectNode reserved = solved(body("Ana", email, "Negocio", "admin", null, "other"));
        ObjectNode badRfc = solved(body("Ana", email, "Negocio", newSlug("rfc"), "XYZ", "other"));
        ObjectNode badType = solved(body("Ana", email, "Negocio", newSlug("tipo"), null, "bakery"));

        assertThat(post(Uuid7.next().toString(), unsolved).getStatus()).isEqualTo(403);
        assertThat(post(Uuid7.next().toString(), reserved).getStatus()).isEqualTo(400);
        assertThat(post(Uuid7.next().toString(), badRfc).getStatus()).isEqualTo(400);
        assertThat(post(Uuid7.next().toString(), badType).getStatus()).isEqualTo(400);
        assertThat(post(UUID.randomUUID().toString(), solved(body("Ana", email, "Negocio", newSlug("v4"), null, "other")))
                .getStatus()).as("a key that is not a UUIDv7").isEqualTo(400);
        assertThat(provider.invitationsTo(email)).isZero();
    }

    private MockHttpServletResponse signUp(UUID key, ObjectNode filled) throws Exception {
        return post(key.toString(), solved(filled));
    }

    private MockHttpServletResponse post(String key, ObjectNode body) throws Exception {
        return post(key, body, request -> request);
    }

    private MockHttpServletResponse post(String key, ObjectNode body, RequestPostProcessor caller) throws Exception {
        return mvc.perform(MockMvcRequestBuilders.post("/public/signup").with(caller)
                .header("Idempotency-Key", key).contentType(MediaType.APPLICATION_JSON).content(body.toString()))
                .andReturn().getResponse();
    }

    private ObjectNode solved(ObjectNode filled) throws Exception {
        JsonNode challenge = JSON.readTree(mvc.perform(get("/public/signup/challenge")).andReturn().getResponse().getContentAsString());
        return filled.put("challenge", challenge.get("challenge").asString())
                .put("solution", solve(challenge.get("challenge").asString(), challenge.get("bits").asInt()));
    }

    private static ObjectNode body(String owner, String email, String business, String slug, String rfc, String type) {
        ObjectNode body = JSON.createObjectNode().put("ownerName", owner).put("email", email).put("businessName", business)
                .put("slug", slug).put("businessType", type);
        if (rfc != null) {
            body.put("rfc", rfc);
        }
        return body;
    }

    private static String codeOf(MockHttpServletResponse response) throws Exception {
        return JSON.readTree(response.getContentAsString()).get("code").asString();
    }

    private static String newSlug(String prefix) {
        return prefix + "-" + Uuid7.next().toString().substring(24);
    }

    private static String newEmail() {
        return "owner-" + Uuid7.next() + "@example.com";
    }

    /** Finds the nonce the browser would: {@code SHA-256(challenge:nonce)} must start with {@code bits} zero bits. */
    static String solve(String challenge, int bits) {
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            for (long nonce = 0; ; nonce++) {
                byte[] hash = sha.digest((challenge + ":" + nonce).getBytes(StandardCharsets.UTF_8));
                if (leadingZeroBits(hash) >= bits) {
                    return Long.toString(nonce);
                }
            }
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    private static int leadingZeroBits(byte[] hash) {
        int bits = 0;
        for (byte value : hash) {
            if (value == 0) {
                bits += 8;
                continue;
            }
            return bits + Integer.numberOfLeadingZeros(value & 0xff) - 24;
        }
        return bits;
    }
}
