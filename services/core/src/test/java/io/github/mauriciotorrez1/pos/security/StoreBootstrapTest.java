package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.identity.DeviceToken;
import io.github.mauriciotorrez1.pos.core.identity.EnrollmentKey;
import io.github.mauriciotorrez1.pos.core.identity.StoreBootstrap;
import io.github.mauriciotorrez1.pos.core.identity.StoreBootstrap.BootstrapResult;
import io.github.mauriciotorrez1.pos.core.identity.StoreBootstrap.StorePlan;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The operator bootstrap of E1-82 (ADR 0117): it creates the store once, its key re-enrolls the same register, and the
 * lookup of a key with no business pinned shows only the row of that key.
 */
class StoreBootstrapTest extends SecuredApiTest {

    private final JsonMapper json = JsonMapper.builder().build();

    @Autowired
    @Qualifier("appJdbc")
    private JdbcTemplate app;

    private StoreBootstrap bootstrap;

    @BeforeEach
    void setUp() {
        // A fresh window of the attempt limit, and the clock the core also uses, so the key expires when the core says.
        clock.advance(Duration.ofMinutes(16));
        bootstrap = new StoreBootstrap(admin.getDataSource(), clock);
    }

    private static StorePlan planFor(String tenantName) {
        return new StorePlan(tenantName, "MATRIZ", "Matriz", "C1", "Caja 1");
    }

    private static String uniqueName() {
        return "Tlapalería " + UUID.randomUUID().toString().substring(0, 8);
    }

    private JsonNode enroll(String key) {
        var reply = call(null, HttpMethod.POST, "/registers/enroll", "{\"code\": \"" + key + "\", \"requestId\": \"" + Uuid7.next() + "\"}");
        assertThat(reply.status()).as(reply.body()).isEqualTo(201);
        return json.readTree(reply.body());
    }

    @Test
    void theFirstRunCreatesTheStoreAndItsKeyEnrollsTheRegisterItCreated() {
        String name = uniqueName();

        BootstrapResult result = bootstrap.run(planFor(name));

        assertThat(result.createdTenant()).isTrue();
        assertThat(result.createdBranch()).isTrue();
        assertThat(result.createdRegister()).isTrue();
        assertThat(result.key()).matches("[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}");
        assertThat(result.toString()).doesNotContain(result.key());
        assertThat(admin.queryForObject("SELECT name FROM tenant WHERE id = ?", String.class, result.tenantId())).isEqualTo(name);
        JsonNode enrolled = enroll(result.key());
        assertThat(enrolled.get("registerId").asString()).isEqualTo(result.registerId().toString());
        assertThat(enrolled.get("registerCode").asString()).isEqualTo("C1");
        assertThat(DeviceToken.tenantOf(enrolled.get("deviceToken").asString())).contains(result.tenantId());
        assertThat(admin.queryForObject("SELECT count(*) FROM register WHERE tenant_id = ?", Long.class, result.tenantId())).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'register.enrolled'",
                Long.class, result.tenantId())).isEqualTo(1);
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND actor_id IS NULL AND action = 'register.enrollment_code_issued'
                AND new_value->>'issued_by' = 'operator'
                """, Long.class, result.tenantId())).isEqualTo(1);
    }

    @Test
    void runningAgainCreatesNothingAndTheNewKeyReplacesTheCredentialOfTheSameRegister() {
        String name = uniqueName();
        BootstrapResult first = bootstrap.run(planFor(name));
        String oldToken = enroll(first.key()).get("deviceToken").asString();
        UUID owner = Uuid7.next();
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, 'Dueño', 'owner')", owner, first.tenantId());
        admin.update("UPDATE register_device SET revoked_at = now(), revoked_by = ? WHERE register_id = ?", owner, first.registerId());

        BootstrapResult second = bootstrap.run(planFor(name.toUpperCase()));
        String newToken = enroll(second.key()).get("deviceToken").asString();

        assertThat(second.createdTenant() || second.createdBranch() || second.createdRegister()).isFalse();
        assertThat(second.tenantId()).isEqualTo(first.tenantId());
        assertThat(second.registerId()).isEqualTo(first.registerId());
        var device = admin.queryForMap("SELECT token_hash, revoked_at FROM register_device WHERE register_id = ?", first.registerId());
        assertThat(device.get("token_hash")).isEqualTo(DeviceToken.hash(newToken)).isNotEqualTo(DeviceToken.hash(oldToken));
        assertThat(device.get("revoked_at")).as("enrolling again lifts the revocation").isNull();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'register.reenrolled'",
                Long.class, first.tenantId())).isEqualTo(1);
    }

    @Test
    void theApplicationRoleCannotRunItBecauseItWouldNotSeeTheBusiness() {
        StoreBootstrap withAppRole = new StoreBootstrap(app.getDataSource(), clock);

        assertThatThrownBy(() -> withAppRole.run(planFor(uniqueName()))).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("migrator");
    }

    @Test
    void aPlanWithABadCodeIsRefusedBeforeTouchingTheDatabase() {
        assertThatThrownBy(() -> new StorePlan("Tlapalería", "matriz", "Matriz", "C1", "Caja 1"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new StorePlan(" ", "MATRIZ", "Matriz", "C1", "Caja 1"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void withoutABusinessTheLookupShowsOnlyTheRowOfTheKeyAndWithABusinessItAddsNothing() {
        BootstrapResult one = bootstrap.run(planFor(uniqueName()));
        BootstrapResult other = bootstrap.run(planFor(uniqueName()));
        String hash = EnrollmentKey.hash(EnrollmentKey.normalize(one.key()).orElseThrow());
        TransactionTemplate transaction = new TransactionTemplate(new DataSourceTransactionManager(app.getDataSource()));

        List<UUID> withNoBusiness = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.enrollment_code_hash', ?, true)", String.class, hash);
            return app.queryForList("SELECT tenant_id FROM enrollment_code", UUID.class);
        });
        List<UUID> pinnedToTheOther = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.tenant_id', ?, true)", String.class, other.tenantId().toString());
            app.queryForObject("SELECT set_config('app.enrollment_code_hash', ?, true)", String.class, hash);
            return app.queryForList("SELECT tenant_id FROM enrollment_code WHERE code_hash = ?", UUID.class, hash);
        });
        Integer withoutTheKey = transaction.execute(status -> app.queryForObject("SELECT count(*) FROM enrollment_code", Integer.class));
        Integer spentFromNowhere = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.enrollment_code_hash', ?, true)", String.class, hash);
            return app.update("UPDATE enrollment_code SET redeemed_at = now() WHERE code_hash = ?", hash);
        });

        assertThat(withNoBusiness).containsExactly(one.tenantId());
        assertThat(pinnedToTheOther).as("the key of one business is invisible from another").isEmpty();
        assertThat(withoutTheKey).isZero();
        assertThat(spentFromNowhere).as("the lookup policy only reads").isZero();
    }
}
