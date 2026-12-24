package io.github.mauriciotorrez1.pos.core.catalog;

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
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * The minimum margin of a business (ADR 0136): real PostgreSQL with row-level security and the real HTTP layer and
 * permissions.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class PricingSettingsTest {

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business') ON CONFLICT DO NOTHING", business);
        }
    }

    @Test
    void aBusinessThatNeverChoseUsesFifteenPercent() throws Exception {
        MvcResult result = mvc.perform(get("/pricing/settings").with(token(tenant, "owner"))).andReturn();

        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        assertThat(result.getResponse().getContentAsString()).isEqualTo("{\"minMarginBasisPoints\":1500}");
        assertThat(rows(tenant)).isZero();
    }

    @Test
    void onlyTheOwnerReadsOrChangesIt() throws Exception {
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(mvc.perform(get("/pricing/settings").with(token(tenant, role))).andReturn().getResponse().getStatus())
                    .isEqualTo(403);
            assertThat(change(tenant, role, "2000").getResponse().getStatus()).isEqualTo(403);
        }
        assertThat(rows(tenant)).isZero();
    }

    @Test
    void theOwnerChangesItEveryChangeIsAuditedOnceAndOtherBusinessesKeepTheirs() throws Exception {
        assertThat(change(tenant, "owner", "2000").getResponse().getContentAsString())
                .isEqualTo("{\"minMarginBasisPoints\":2000}");
        change(tenant, "owner", "2000");
        change(tenant, "owner", "2500");

        assertThat(read(tenant)).isEqualTo("{\"minMarginBasisPoints\":2500}");
        assertThat(read(otherTenant)).isEqualTo("{\"minMarginBasisPoints\":1500}");
        assertThat(admin.queryForList("""
                SELECT (old_value->>'minMarginBasisPoints') || '>' || (new_value->>'minMarginBasisPoints') FROM audit_log
                WHERE tenant_id = ? AND action = 'pricing.settings.changed'""", String.class, tenant))
                .containsExactlyInAnyOrder("1500>2000", "2000>2500");
        assertThat(rows(otherTenant)).isZero();
    }

    @Test
    void aMarginOutOfRangeOrMissingChangesNothing() throws Exception {
        for (String body : new String[] {"-1", "9001", "null"}) {
            MvcResult refused = change(tenant, "owner", body);
            assertThat(refused.getResponse().getStatus()).as(body).isEqualTo(422);
            assertThat(refused.getResponse().getContentAsString()).contains("invalid_setting");
        }
        assertThat(change(tenant, "owner", "9000").getResponse().getStatus()).isEqualTo(200);
        assertThat(change(tenant, "owner", "0").getResponse().getStatus()).isEqualTo(200);
        assertThat(read(tenant)).isEqualTo("{\"minMarginBasisPoints\":0}");
    }

    @Test
    void theTableForcesRowLevelSecurity() {
        assertThat(admin.queryForObject("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'pricing_setting'""",
                Boolean.class)).isTrue();
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private String read(UUID business) throws Exception {
        MvcResult result = mvc.perform(get("/pricing/settings").with(token(business, "owner"))).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return result.getResponse().getContentAsString();
    }

    private MvcResult change(UUID business, String role, String basisPoints) throws Exception {
        return mvc.perform(put("/pricing/settings").with(token(business, role)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"minMarginBasisPoints\":" + basisPoints + "}")).andReturn();
    }

    private long rows(UUID business) {
        Long count = admin.queryForObject("SELECT count(*) FROM pricing_setting WHERE tenant_id = ?", Long.class, business);
        return count == null ? 0 : count;
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
