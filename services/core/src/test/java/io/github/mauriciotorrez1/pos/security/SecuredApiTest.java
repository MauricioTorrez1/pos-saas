package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.UUID;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureRestTestClient;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.client.RestTestClient;

/**
 * Base of the tests that call the API with real Supabase Auth tokens (AUTH-06). The subclasses share one Spring
 * context (one PostgreSQL and one Supabase Auth), so each of them seeds its own business and never truncates tables.
 */
@SpringBootTest(classes = CoreApplication.class, webEnvironment = WebEnvironment.RANDOM_PORT)
@AutoConfigureRestTestClient
@Import({PostgresTestConfiguration.class, SupabaseAuthTestConfiguration.class, TestClockConfiguration.class,
        FakeIdentityProviderConfiguration.class})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
public abstract class SecuredApiTest {

    @Autowired
    protected RestTestClient client;

    @Autowired
    protected SupabaseAuthTestClient supabaseAuth;

    @Autowired
    protected TestClockConfiguration.MutableClock clock;

    @Autowired
    @Qualifier("adminJdbc")
    protected JdbcTemplate admin;

    /** A person with a Supabase account linked to a user row, as the panel would have after the owner invites them. */
    public static final class Actor {

        private final UUID userId;
        private final SupabaseAuthTestClient supabaseAuth;
        private final boolean refreshable;
        private SupabaseAuthTestClient.Session session;
        private long sessionStartedAt;

        Actor(UUID userId, SupabaseAuthTestClient supabaseAuth, SupabaseAuthTestClient.Session session, boolean refreshable) {
            this.userId = userId;
            this.supabaseAuth = supabaseAuth;
            this.session = session;
            this.refreshable = refreshable;
            this.sessionStartedAt = System.currentTimeMillis();
        }

        /** The id of the user row. */
        public UUID id() {
            return userId;
        }

        /** The {@code Authorization} header value of a real access token, refreshed when it is two minutes old. */
        public String bearer() {
            // Tokens live 10 minutes and a slow machine can take longer than that to run a class. A person the hook
            // no longer accepts cannot refresh, so their first token is kept: the tests that use it are short.
            if (refreshable && System.currentTimeMillis() - sessionStartedAt > 120_000) {
                session = supabaseAuth.refresh(session);
                sessionStartedAt = System.currentTimeMillis();
            }
            return "Bearer " + session.accessToken();
        }
    }

    /**
     * Creates a business with one branch.
     *
     * @return the id of the business
     */
    protected UUID seedTenant() {
        UUID tenant = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, ?)", tenant, "Business " + tenant);
        admin.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, ?, 'MAIN', 'Main branch')", Uuid7.next(), tenant);
        return tenant;
    }

    /**
     * Creates a Supabase account, a row of {@code app_user} and the link between them, and signs the person in. An
     * owner also enrolls a TOTP factor, so their token is {@code aal2} as production requires (ADR 0118). An inactive
     * person signs in while active and is then deactivated: the hook would refuse them a token, so this is the only
     * way to prove the core also rejects a token issued before the change (defense in depth).
     *
     * @param tenant the business of the user
     * @param role   the role stored for the user
     * @param active whether the user is active
     * @return the new person
     */
    protected Actor seedActor(UUID tenant, Role role, boolean active) {
        UUID userId = Uuid7.next();
        String email = SupabaseAuthTestClient.newEmail(role.value());
        link(tenant, userId, role, email);
        SupabaseAuthTestClient.Session session = supabaseAuth.signIn(email);
        if (role == Role.OWNER) {
            session = supabaseAuth.enrollTotp(session);
        }
        if (!active) {
            admin.update("UPDATE app_user SET active = false WHERE tenant_id = ? AND id = ?", tenant, userId);
        }
        return new Actor(userId, supabaseAuth, session, active);
    }

    /**
     * Creates a person whose token names the business but who has no {@code app_user} row any more: they sign in
     * while linked, and then the link and the row are removed.
     *
     * @param tenant the business to put in the token
     * @return the person, whose id is meaningless
     */
    protected Actor seedLoginWithoutUser(UUID tenant) {
        UUID userId = Uuid7.next();
        String email = SupabaseAuthTestClient.newEmail("ghost");
        link(tenant, userId, Role.CASHIER, email);
        SupabaseAuthTestClient.Session session = supabaseAuth.signIn(email);
        admin.update("DELETE FROM auth_identity WHERE tenant_id = ? AND app_user_id = ?", tenant, userId);
        admin.update("DELETE FROM app_user WHERE tenant_id = ? AND id = ?", tenant, userId);
        return new Actor(userId, supabaseAuth, session, false);
    }

    /**
     * Creates a confirmed Supabase account and links it to a new active {@code app_user} row of the business.
     *
     * @param tenant the business
     * @param userId the id of the new user row
     * @param role   the role of the user
     * @param email  the address of the account
     * @return the id of the Supabase account
     */
    protected String link(UUID tenant, UUID userId, Role role, String email) {
        String subject = supabaseAuth.createUser(email);
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject, active) VALUES (?, ?, ?, ?, ?, true)",
                userId, tenant, email, role.value(), subject);
        admin.update("INSERT INTO auth_identity (auth_user_id, tenant_id, app_user_id) VALUES (?, ?, ?)",
                UUID.fromString(subject), tenant, userId);
        return subject;
    }

    /** What a call answered. */
    protected record Reply(int status, String body, org.springframework.http.HttpHeaders headers) {
    }

    /**
     * Calls the API and returns only the status code.
     *
     * @param actor  who calls, or {@code null} for no token
     * @param method the HTTP method
     * @param path   the path, with every placeholder already replaced
     * @param body   the JSON body, or {@code null}
     * @return the HTTP status code
     */
    protected int status(Actor actor, HttpMethod method, String path, String body) {
        return call(actor, method, path, body).status();
    }

    /**
     * Calls the API.
     *
     * @param actor  who calls, or {@code null} for no token
     * @param method the HTTP method
     * @param path   the path, with every placeholder already replaced
     * @param body   the JSON body, or {@code null}
     * @return the status, body and headers
     */
    protected Reply call(Actor actor, HttpMethod method, String path, String body) {
        RestTestClient.RequestBodySpec request = client.method(method).uri(path);
        if (actor != null) {
            request = request.header("Authorization", actor.bearer());
        }
        var result = body == null
                ? request.exchange().expectBody(String.class).returnResult()
                : request.contentType(MediaType.APPLICATION_JSON).body(body).exchange().expectBody(String.class).returnResult();
        return new Reply(result.getStatus().value(), result.getResponseBody(), result.getResponseHeaders());
    }

    /**
     * Calls {@code GET} on the API and returns the JSON body.
     *
     * @param actor who calls
     * @param path  the path
     * @return the response body
     */
    protected String bodyOf(Actor actor, String path) {
        return client.get().uri(path).header("Authorization", actor.bearer())
                .exchange().expectBody(String.class).returnResult().getResponseBody();
    }
}
