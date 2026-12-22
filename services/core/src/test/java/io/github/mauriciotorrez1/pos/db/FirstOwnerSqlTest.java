package io.github.mauriciotorrez1.pos.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Runs {@code infra/supabase/link-first-owner.sql}, the documented way to link the first owner of a business
 * (AUTH-05, step 20 of the deploy guide), against a stub {@code auth.users}. It runs as the administrator, the way the
 * SQL Editor runs as {@code postgres}; the application role, bound by row-level security, is refused.
 */
@SpringBootTest(classes = CoreApplication.class)
@Import(PostgresTestConfiguration.class)
class FirstOwnerSqlTest {

    private static final Path SCRIPT = Path.of("..", "..", "infra", "supabase", "link-first-owner.sql");

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    private String businessName;
    private UUID business;
    private String email;
    private UUID account;

    @BeforeEach
    void seedABusinessAndAnInvitedAccount() {
        admin.execute("CREATE SCHEMA IF NOT EXISTS auth");
        admin.execute("CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text)");
        business = Uuid7.next();
        businessName = "Negocio " + business;
        admin.update("INSERT INTO tenant (id, name) VALUES (?, ?)", business, businessName);
        account = UUID.randomUUID();
        email = "duena-" + account.toString().substring(0, 8) + "@example.com";
        admin.update("INSERT INTO auth.users (id, email) VALUES (?, ?)", account, email);
    }

    private String script(String ownerEmail, String name) throws IOException {
        return Files.readString(SCRIPT, StandardCharsets.UTF_8)
                .replace("'CORREO_DEL_DUENO'", "'" + ownerEmail + "'")
                .replace("'NOMBRE_DEL_DUENO'", "'" + name + "'")
                .replace("'Tlapalería'", "'" + businessName + "'");
    }

    private void runScript(String ownerEmail, String name) throws IOException {
        admin.execute(script(ownerEmail, name));
    }

    @Test
    void itCreatesTheOwnerAndTheLinkTheTokenHookReads() throws IOException {
        runScript(email.toUpperCase(), "Dueña");

        UUID person = admin.queryForObject("SELECT app_user_id FROM auth_identity WHERE auth_user_id = ?", UUID.class, account);
        assertThat(admin.queryForObject("SELECT tenant_id FROM auth_identity WHERE auth_user_id = ?", UUID.class, account))
                .isEqualTo(business);
        assertThat(admin.queryForObject("SELECT role FROM app_user WHERE id = ?", String.class, person)).isEqualTo("owner");
        assertThat(admin.queryForObject("SELECT idp_subject FROM app_user WHERE id = ?", String.class, person))
                .isEqualTo(account.toString());
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE action = 'user.owner_linked' AND entity_id = ?",
                Integer.class, person)).isEqualTo(1);
    }

    @Test
    void runningItAgainChangesNothing() throws IOException {
        runScript(email, "Dueña");
        runScript(email, "Dueña");

        assertThat(admin.queryForObject("SELECT count(*) FROM app_user WHERE tenant_id = ?", Integer.class, business)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM auth_identity WHERE tenant_id = ?", Integer.class, business)).isEqualTo(1);
    }

    @Test
    void itReusesAnOwnerTheRegisterAlreadyKnows() throws IOException {
        UUID existing = Uuid7.next();
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, 'Dueña de la caja', 'owner')",
                existing, business);

        runScript(email, "Otro nombre");

        assertThat(admin.queryForObject("SELECT app_user_id FROM auth_identity WHERE auth_user_id = ?", UUID.class, account))
                .isEqualTo(existing);
        assertThat(admin.queryForObject("SELECT count(*) FROM app_user WHERE tenant_id = ?", Integer.class, business)).isEqualTo(1);
    }

    @Test
    void aRoleBoundByRowLevelSecurityIsRefused() throws IOException {
        String sql = script(email, "Dueña");

        assertThatThrownBy(() -> app.execute(sql)).hasMessageContaining("SQL Editor");
    }

    @Test
    void anUnknownAddressOrBusinessStopsWithoutWriting() {
        assertThatThrownBy(() -> runScript("nadie@example.com", "Nadie")).hasMessageContaining("No Supabase account");

        businessName = "No existe " + business;
        assertThatThrownBy(() -> runScript(email, "Dueña")).hasMessageContaining("No business is called");
        assertThat(admin.queryForObject("SELECT count(*) FROM auth_identity WHERE auth_user_id = ?", Integer.class, account)).isZero();
    }
}
