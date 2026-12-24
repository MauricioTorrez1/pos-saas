package io.github.mauriciotorrez1.pos.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Prepares a database the way a Supabase project comes (the Data API roles with every privilege on public, also on
 * objects created later), runs every migration, and checks that those roles reach nothing in public (ADR 0129).
 */
class SupabaseApiRolesTest {

    private static final List<String> API_ROLES = List.of("anon", "authenticated", "service_role");

    private static PostgreSQLContainer postgres;
    private static JdbcTemplate admin;

    @BeforeAll
    static void migrateADatabaseThatLooksLikeSupabase() {
        postgres = new PostgreSQLContainer(PostgresTestConfiguration.IMAGE);
        postgres.start();
        DataSource dataSource = new DriverManagerDataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
        admin = new JdbcTemplate(dataSource);

        for (String role : API_ROLES) {
            admin.execute("CREATE ROLE " + role + " NOLOGIN");
        }
        String roles = String.join(", ", API_ROLES);
        admin.execute("GRANT USAGE ON SCHEMA public TO " + roles);
        admin.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO " + roles);
        admin.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO " + roles);
        admin.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO " + roles);

        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").load().migrate();
    }

    @AfterAll
    static void stopTheDatabase() {
        postgres.stop();
    }

    @Test
    void theApiRolesHaveNoPrivilegeOnAnyTableOrSequenceOfPublic() {
        for (String role : API_ROLES) {
            List<String> reachable = admin.queryForList("""
                    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
                      AND (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(?, c.oid, 'USAGE, SELECT, UPDATE')
                                ELSE has_table_privilege(?, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                           END)
                    ORDER BY c.relname
                    """, String.class, role, role);

            assertThat(reachable).as("objects of public that %s can use", role).isEmpty();
        }
    }

    @Test
    void theApiRolesCannotRunTheTokenHook() {
        for (String role : API_ROLES) {
            Boolean canExecute = admin.queryForObject(
                    "SELECT has_function_privilege(?, 'public.custom_access_token_hook(jsonb)', 'EXECUTE')", Boolean.class, role);

            assertThat(canExecute).as("%s runs the token hook", role).isFalse();
        }
    }

    @Test
    void aTableCreatedLaterIsNotGrantedToTheApiRoles() {
        admin.execute("CREATE TABLE later_table (id int)");
        try {
            for (String role : API_ROLES) {
                Boolean canRead = admin.queryForObject("SELECT has_table_privilege(?, 'public.later_table', 'SELECT')", Boolean.class, role);

                assertThat(canRead).as("%s reads a table created after the migration", role).isFalse();
            }
        } finally {
            admin.execute("DROP TABLE later_table");
        }
    }

    @Test
    void anAnonymousRequestIsDeniedTheOutboxAndTheFlywayHistory() throws SQLException {
        try (Connection connection = admin.getDataSource().getConnection()) {
            JdbcTemplate asAnon = new JdbcTemplate(new SingleConnectionDataSource(connection, true));
            asAnon.execute("SET ROLE anon");
            try {
                assertThatThrownBy(() -> asAnon.queryForList("SELECT * FROM event_publication")).rootCause().hasMessageContaining("permission denied");
                assertThatThrownBy(() -> asAnon.queryForList("SELECT * FROM flyway_schema_history")).rootCause().hasMessageContaining("permission denied");
                assertThatThrownBy(() -> asAnon.update("DELETE FROM tenant")).rootCause().hasMessageContaining("permission denied");
            } finally {
                try (Statement statement = connection.createStatement()) {
                    statement.execute("RESET ROLE");
                }
            }
        }
    }

    @Test
    void theRolesTheSystemUsesKeepTheirAccess() {
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'public.event_publication', 'SELECT, INSERT, UPDATE, DELETE')",
                Boolean.class)).isTrue();
        assertThat(admin.queryForObject("SELECT has_function_privilege('supabase_auth_admin', 'public.custom_access_token_hook(jsonb)', 'EXECUTE')",
                Boolean.class)).isTrue();
        assertThat(admin.queryForObject("SELECT has_table_privilege('supabase_auth_admin', 'public.auth_identity', 'SELECT')",
                Boolean.class)).isTrue();
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_analytics', 'public.sale', 'SELECT')", Boolean.class)).isTrue();
    }
}
