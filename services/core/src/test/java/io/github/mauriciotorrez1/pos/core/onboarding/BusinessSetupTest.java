package io.github.mauriciotorrez1.pos.core.onboarding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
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
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The setup wizard against a real PostgreSQL with row-level security (F4-02, ADR 0156): a type seeds its units,
 * categories, tax, modules, shortcuts and ticket header; running it again replaces them without duplicating anything
 * and keeps the margin the owner chose; the plan narrows the modules; only the owner runs it and each business sees
 * only its own setup.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class BusinessSetupTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private JwtRequestPostProcessor owner;

    @BeforeEach
    void seedAFreeBusiness() {
        admin.update("INSERT INTO tenant (id, name, rfc) VALUES (?, 'Nevería Torres', 'TOR850101AB1')", tenant);
        admin.update("INSERT INTO tenant_plan (tenant_id, plan) VALUES (?, 'free')", tenant);
        owner = token(tenant, "owner");
    }

    @Test
    void anIceCreamShopStartsWithItsUnitsCategoriesModulesAndTicketAndTheFreePlanNarrowsTheModules() throws Exception {
        assertThat(mvc.perform(get("/setup").with(owner)).andReturn().getResponse().getStatus()).as("before the wizard").isEqualTo(404);

        JsonNode setup = JSON.readTree(apply(owner, "{\"businessType\":\"ice_cream\"}").getContentAsString());

        assertThat(setup.get("businessType").asString()).isEqualTo("ice_cream");
        assertThat(setup.get("units").toString()).isEqualTo("[\"piece\",\"kilogram\",\"liter\"]");
        assertThat(setup.get("categories").toString()).contains("Helados", "Toppings");
        assertThat(setup.get("modules").toString()).contains("recipes", "invoicing").doesNotContain("traceability");
        assertThat(setup.get("effectiveModules").toString()).isEqualTo("[\"recipes\"]");
        assertThat(setup.get("taxRateBp").asInt()).isEqualTo(1600);
        assertThat(setup.get("ticketHeader").asString()).startsWith("Nevería Torres\nRFC: TOR850101AB1\n");
        assertThat(setup.get("shortcuts").get("modifiers").asString()).isEqualTo("F6");
        assertThat(setup.get("revision").asInt()).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT business_type FROM tenant WHERE id = ?", String.class, tenant)).isEqualTo("ice_cream");
        assertThat(admin.queryForObject("SELECT min_margin_bp FROM pricing_setting WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(3000);
    }

    @Test
    void runningTheWizardAgainReplacesItsChoicesWithoutDuplicatingAndKeepsTheMarginTheOwnerChose() throws Exception {
        apply(owner, "{\"businessType\":\"ice_cream\"}");
        admin.update("UPDATE pricing_setting SET min_margin_bp = 2200 WHERE tenant_id = ?", tenant);

        JsonNode again = JSON.readTree(apply(owner,
                "{\"businessType\":\"hardware\",\"modules\":[\"purchasing\",\"traceability\"],\"ticketHeader\":\"Ferretería Torres\"}")
                .getContentAsString());
        apply(owner, "{\"businessType\":\"hardware\",\"modules\":[\"purchasing\",\"traceability\"],\"ticketHeader\":\"Ferretería Torres\"}");

        assertThat(again.get("revision").asInt()).isEqualTo(2);
        assertThat(again.get("categories").toString()).contains("Plomería").doesNotContain("Helados");
        assertThat(again.get("effectiveModules").toString()).isEqualTo("[\"traceability\",\"purchasing\"]");
        assertThat(again.get("ticketHeader").asString()).isEqualTo("Ferretería Torres");
        assertThat(admin.queryForObject("SELECT count(*) FROM tenant_setup WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT revision FROM tenant_setup WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(3);
        assertThat(admin.queryForObject("SELECT cardinality(categories) FROM tenant_setup WHERE tenant_id = ?", Integer.class, tenant))
                .isEqualTo(8);
        assertThat(admin.queryForObject("SELECT min_margin_bp FROM pricing_setting WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(2200);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'business.setup_applied'",
                Integer.class, tenant)).isEqualTo(3);
    }

    @Test
    void onlyTheOwnerRunsTheWizardAndEachBusinessSeesOnlyItsOwnSetup() throws Exception {
        UUID other = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otra')", other);
        JwtRequestPostProcessor otherOwner = token(other, "owner");
        apply(owner, "{\"businessType\":\"ice_cream\"}");

        assertThat(apply(token(tenant, "manager"), "{\"businessType\":\"other\"}").getStatus()).isEqualTo(403);
        assertThat(mvc.perform(get("/setup").with(otherOwner)).andReturn().getResponse().getStatus()).isEqualTo(404);
        assertThat(apply(owner, "{\"businessType\":\"bakery\"}").getStatus()).isEqualTo(400);
        assertThat(apply(owner, "{\"businessType\":\"other\",\"modules\":[\"teleport\"]}").getStatus()).isEqualTo(400);
        assertThat(admin.queryForObject("SELECT business_type FROM tenant_setup WHERE tenant_id = ?", String.class, tenant)).isEqualTo("ice_cream");
    }

    private MockHttpServletResponse apply(JwtRequestPostProcessor who, String body) throws Exception {
        return mvc.perform(put("/setup").with(who).contentType(MediaType.APPLICATION_JSON).content(body)).andReturn().getResponse();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
