package io.github.mauriciotorrez1.pos.core.alerts;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** {@code /fraud-alerts} over the real HTTP layer, permissions and database (ADR 0146). */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class FraudAlertsApiTest {

    private static final String DEFAULTS = "{\"returnSpikeEnabled\":true,\"returnSpikeMinCount\":3,"
            + "\"returnSpikeMultiplierPct\":300,\"cutShortageEnabled\":true,\"cutShortageMinCents\":5000,"
            + "\"cutShortageMinCount\":3,\"priceDropEnabled\":true,\"priceDropMinPct\":30,\"offHoursEnabled\":true,"
            + "\"offHoursMaxShareBp\":100,\"dailyCap\":10,\"emailEnabled\":true}";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID cashier = Uuid7.next();
    private final UUID manager = Uuid7.next();

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio') ON CONFLICT DO NOTHING", business);
        }
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, 'Ana', 'cashier')", cashier, tenant);
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, 'Mario', 'manager')", manager, tenant);
    }

    @Test
    void onlyTheOwnerReachesTheAlerts() throws Exception {
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(status(mvc.perform(get("/fraud-alerts").with(token(tenant, role))).andReturn())).isEqualTo(403);
            assertThat(status(mvc.perform(post("/fraud-alerts/evaluate").with(token(tenant, role))).andReturn())).isEqualTo(403);
            assertThat(status(mvc.perform(get("/fraud-alerts/settings").with(token(tenant, role))).andReturn())).isEqualTo(403);
        }
    }

    @Test
    void theOwnerFindsReviewsAndCannotReviewTwiceAndEveryReviewIsAudited() throws Exception {
        steepPriceDrop();
        MvcResult evaluated = mvc.perform(post("/fraud-alerts/evaluate").with(token(tenant, "owner"))).andReturn();
        assertThat(evaluated.getResponse().getContentAsString()).isEqualTo("{\"created\":1}");
        String id = admin.queryForObject("SELECT id::text FROM fraud_alert WHERE tenant_id = ?", String.class, tenant);

        String listed = mvc.perform(get("/fraud-alerts?status=open").with(token(tenant, "owner"))).andReturn()
                .getResponse().getContentAsString();
        assertThat(listed).contains(id, "\"rule\":\"price_drop\"", "\"userName\":\"Ana\"", "\"status\":\"open\"");
        assertThat(mvc.perform(get("/fraud-alerts").with(token(otherTenant, "owner"))).andReturn().getResponse()
                .getContentAsString()).isEqualTo("[]");
        assertThat(status(mvc.perform(get("/fraud-alerts/" + id).with(token(otherTenant, "owner"))).andReturn()))
                .as("another business cannot read it").isEqualTo(404);

        MvcResult dismissed = review(id, "dismiss", "{\"note\":\"Era una oferta acordada\"}");
        assertThat(status(dismissed)).isEqualTo(200);
        assertThat(dismissed.getResponse().getContentAsString())
                .contains("\"status\":\"dismissed\"", "\"resolutionNote\":\"Era una oferta acordada\"");
        assertThat(status(review(id, "acknowledge", "{}"))).isEqualTo(409);
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'fraud_alert'",
                String.class, tenant)).containsExactly("fraud_alert.dismissed");
        assertThat(mvc.perform(get("/fraud-alerts?status=open").with(token(tenant, "owner"))).andReturn().getResponse()
                .getContentAsString()).isEqualTo("[]");
    }

    @Test
    void theThresholdsStartAtTheDefaultsAndAreValidatedAndAudited() throws Exception {
        assertThat(mvc.perform(get("/fraud-alerts/settings").with(token(tenant, "owner"))).andReturn().getResponse()
                .getContentAsString()).isEqualTo(DEFAULTS);

        MvcResult refused = changeSettings(DEFAULTS.replace("\"dailyCap\":10", "\"dailyCap\":0"));
        assertThat(status(refused)).isEqualTo(422);
        assertThat(refused.getResponse().getContentAsString()).contains("dailyCap");

        assertThat(status(changeSettings(DEFAULTS.replace("\"priceDropMinPct\":30", "\"priceDropMinPct\":50")))).isEqualTo(200);
        changeSettings(DEFAULTS.replace("\"priceDropMinPct\":30", "\"priceDropMinPct\":50"));
        assertThat(mvc.perform(get("/fraud-alerts/settings").with(token(tenant, "owner"))).andReturn().getResponse()
                .getContentAsString()).contains("\"priceDropMinPct\":50");
        assertThat(mvc.perform(get("/fraud-alerts/settings").with(token(otherTenant, "owner"))).andReturn().getResponse()
                .getContentAsString()).isEqualTo(DEFAULTS);
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'fraud_alert.settings.changed'""",
                Long.class, tenant)).isEqualTo(1L);
    }

    @Test
    void aBadStatusOrAnUnknownAlertIsRefused() throws Exception {
        assertThat(status(mvc.perform(get("/fraud-alerts?status=all").with(token(tenant, "owner"))).andReturn())).isEqualTo(422);
        assertThat(status(review(Uuid7.next().toString(), "acknowledge", "{}"))).isEqualTo(404);
    }

    @Test
    void theTablesForceRowLevelSecurity() {
        assertThat(admin.queryForList("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
                WHERE relname IN ('fraud_alert', 'fraud_alert_setting')""", Boolean.class)).containsExactly(true, true);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private void steepPriceDrop() {
        OffsetDateTime anHourAgo = OffsetDateTime.now().minusHours(1);
        admin.update("""
                INSERT INTO product_price_change (tenant_id, id, op_id, register_id, product_id, previous_unit_price_e4,
                    new_unit_price_e4, changed_by, authorized_by, occurred_at, received_at, discrepancy)
                VALUES (?, ?, ?, ?, ?, 1000000, 100000, ?, ?, ?, ?, false)""", tenant, Uuid7.next(), Uuid7.next(),
                Uuid7.next(), Uuid7.next(), cashier, manager, anHourAgo, anHourAgo);
    }

    private MvcResult review(String id, String action, String body) throws Exception {
        return mvc.perform(post("/fraud-alerts/" + id + "/" + action).with(token(tenant, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content(body)).andReturn();
    }

    private MvcResult changeSettings(String body) throws Exception {
        return mvc.perform(put("/fraud-alerts/settings").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(body)).andReturn();
    }

    private static int status(MvcResult result) {
        return result.getResponse().getStatus();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
