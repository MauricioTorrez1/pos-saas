package io.github.mauriciotorrez1.pos.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The Custom Access Token Hook of Supabase Auth (V32, ADR 0118) is a plain SQL function, so it runs here on
 * PostgreSQL with a stub {@code auth.users}, called as {@code supabase_auth_admin} the way Supabase calls it.
 */
@SpringBootTest(classes = CoreApplication.class)
@Import(PostgresTestConfiguration.class)
class AccessTokenHookTest {

    private static final String HOOK_ROLE = "supabase_auth_admin";
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    private UUID tenant;
    private UUID authUser;

    @BeforeEach
    void seedALinkedCashier() {
        admin.execute("CREATE SCHEMA IF NOT EXISTS auth");
        admin.execute("CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text)");
        admin.execute("TRUNCATE auth_identity, auth.users");
        tenant = Uuid7.next();
        authUser = newLinkedUser(tenant, "cashier", true);
    }

    @Test
    void aLinkedUserGetsTheTenantAndRoleAndKeepsEveryClaimSupabaseRequires() throws Exception {
        JsonNode claims = callHook(event(authUser, baseClaims(authUser))).get("claims");

        assertThat(claims.get("tenant_id").asText()).isEqualTo(tenant.toString());
        assertThat(claims.get("user_role").asText()).isEqualTo("cashier");
        assertThat(claims.get("iss").asText()).isEqualTo("https://ref.supabase.co/auth/v1");
        for (String required : new String[] {"aud", "exp", "iat", "sub", "role", "aal", "session_id", "email", "phone",
                "is_anonymous", "app_metadata", "user_metadata", "amr"}) {
            assertThat(claims.has(required)).as(required).isTrue();
        }
    }

    @Test
    void aTenantAlreadyInTheClaimsIsReplacedByTheLinkedOne() throws Exception {
        String spoofed = baseClaims(authUser).replaceFirst("\\{", "{\"tenant_id\":\"" + Uuid7.next() + "\",\"user_role\":\"owner\",");

        JsonNode claims = callHook(event(authUser, spoofed)).get("claims");

        assertThat(claims.get("tenant_id").asText()).isEqualTo(tenant.toString());
        assertThat(claims.get("user_role").asText()).isEqualTo("cashier");
    }

    @Test
    void anAccountWithoutALinkGetsAnErrorAndNoToken() throws Exception {
        UUID stranger = UUID.randomUUID();
        admin.update("INSERT INTO auth.users (id) VALUES (?)", stranger);

        JsonNode result = callHook(event(stranger, baseClaims(stranger)));

        assertThat(result.has("claims")).isFalse();
        assertThat(result.at("/error/http_code").asInt()).isEqualTo(403);
    }

    @Test
    void anInactivePersonGetsAnErrorAndNoToken() throws Exception {
        UUID inactive = newLinkedUser(tenant, "manager", false);

        JsonNode result = callHook(event(inactive, baseClaims(inactive)));

        assertThat(result.has("claims")).isFalse();
        assertThat(result.at("/error/http_code").asInt()).isEqualTo(403);
    }

    @Test
    void aMalformedEventAbortsTheToken() {
        assertThatThrownBy(() -> callHook("{\"user_id\":\"not-a-uuid\",\"claims\":{}}")).rootCause().hasMessageContaining("uuid");
        assertThatThrownBy(() -> callHook("{\"user_id\":\"" + authUser + "\"}")).rootCause().hasMessageContaining("no claims");
    }

    @Test
    void onlyTheHookRoleMayRunTheHook() {
        assertThatThrownBy(() -> app.queryForObject("SELECT public.custom_access_token_hook(?::jsonb)::text", String.class,
                event(authUser, baseClaims(authUser)))).rootCause().hasMessageContaining("permission denied");
    }

    @Test
    void theHookRoleCanOnlyReadTheLinksAndThePeople() {
        assertThatThrownBy(() -> asHookRole("SELECT count(*) FROM sale")).rootCause().hasMessageContaining("permission denied");
        assertThatThrownBy(() -> asHookRole("SELECT display_name FROM app_user")).rootCause().hasMessageContaining("permission denied");
        assertThatThrownBy(() -> asHookRole("DELETE FROM auth_identity")).rootCause().hasMessageContaining("permission denied");
    }

    @Test
    void theApplicationSeesOnlyTheLinksOfItsOwnBusiness() {
        newLinkedUser(Uuid7.next(), "owner", true);

        Long visible = app.execute((ConnectionCallback<Long>) connection -> {
            connection.setAutoCommit(false);
            try (Statement statement = connection.createStatement()) {
                statement.execute("SET LOCAL app.tenant_id = '" + tenant + "'");
                try (ResultSet rows = statement.executeQuery("SELECT count(*) FROM auth_identity")) {
                    rows.next();
                    return rows.getLong(1);
                }
            } finally {
                connection.rollback();
            }
        });

        assertThat(visible).isOne();
    }

    private UUID newLinkedUser(UUID business, String role, boolean active) {
        UUID person = Uuid7.next();
        UUID account = UUID.randomUUID();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business') ON CONFLICT DO NOTHING", business);
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject, active) VALUES (?, ?, ?, ?, ?, ?)",
                person, business, role, role, account.toString(), active);
        admin.update("INSERT INTO auth.users (id) VALUES (?)", account);
        admin.update("INSERT INTO auth_identity (auth_user_id, tenant_id, app_user_id) VALUES (?, ?, ?)", account, business, person);
        return account;
    }

    /** Calls the hook in a transaction that has switched to the role Supabase Auth uses. */
    private JsonNode callHook(String event) throws Exception {
        String result = admin.execute((ConnectionCallback<String>) connection -> {
            connection.setAutoCommit(false);
            try (Statement statement = connection.createStatement()) {
                statement.execute("SET LOCAL ROLE " + HOOK_ROLE);
                try (PreparedStatement call = connection.prepareStatement("SELECT public.custom_access_token_hook(?::jsonb)::text")) {
                    call.setString(1, event);
                    try (ResultSet rows = call.executeQuery()) {
                        rows.next();
                        return rows.getString(1);
                    }
                }
            } finally {
                connection.rollback();
            }
        });
        return JSON.readTree(result);
    }

    private void asHookRole(String sql) {
        admin.execute((ConnectionCallback<Void>) connection -> {
            connection.setAutoCommit(false);
            try (Statement statement = connection.createStatement()) {
                statement.execute("SET LOCAL ROLE " + HOOK_ROLE);
                statement.execute(sql);
                return null;
            } finally {
                connection.rollback();
            }
        });
    }

    private static String event(UUID user, String claims) {
        return "{\"user_id\":\"" + user + "\",\"authentication_method\":\"password\",\"claims\":" + claims + "}";
    }

    /** The claims Supabase Auth passes in, as its documentation lists them. */
    private static String baseClaims(UUID user) {
        return """
                {"iss":"https://ref.supabase.co/auth/v1","aud":"authenticated","exp":1767225600,"iat":1767225000,
                 "sub":"%s","role":"authenticated","aal":"aal1","session_id":"%s","email":"cajera@example.com",
                 "phone":"","is_anonymous":false,"app_metadata":{"provider":"email"},"user_metadata":{},
                 "amr":[{"method":"password","timestamp":1767225000}]}
                """.formatted(user, UUID.randomUUID());
    }
}
