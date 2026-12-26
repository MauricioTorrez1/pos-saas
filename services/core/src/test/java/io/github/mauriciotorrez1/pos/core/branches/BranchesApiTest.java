package io.github.mauriciotorrez1.pos.core.branches;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** {@code /branches} over the real HTTP layer, permissions and database (F4-05, ADR 0151). */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class BranchesApiTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID mainBranch = Uuid7.next();

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio') ON CONFLICT DO NOTHING", business);
        }
        admin.update("INSERT INTO branch (id, tenant_id, code, name, is_main) VALUES (?, ?, 'MATRIZ', 'Sucursal principal', true)",
                mainBranch, tenant);
        admin.update("INSERT INTO register (id, tenant_id, branch_id, code, name) VALUES (?, ?, ?, 'CAJA-1', 'Mostrador')",
                Uuid7.next(), tenant, mainBranch);
    }

    @Test
    void theOwnerCreatesAndRenamesABranchAndEveryChangeIsAudited() throws Exception {
        MvcResult created = mvc.perform(post("/branches").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"NORTE\",\"name\":\"Sucursal norte\"}")).andReturn();
        assertThat(status(created)).isEqualTo(201);
        String id = JSON.readTree(created.getResponse().getContentAsString()).get("id").asString();

        MvcResult renamed = mvc.perform(put("/branches/" + id).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"NORTE\",\"name\":\"Norte centro\"}")).andReturn();
        assertThat(status(renamed)).isEqualTo(200);

        JsonNode list = JSON.readTree(mvc.perform(get("/branches").with(token(tenant, "manager"))).andReturn().getResponse().getContentAsString());
        assertThat(list).hasSize(2);
        assertThat(list.get(0).get("code").asString()).as("the main branch comes first").isEqualTo("MATRIZ");
        assertThat(list.get(0).get("main").asBoolean()).isTrue();
        assertThat(list.get(0).get("registers")).hasSize(1);
        assertThat(list.get(1).get("name").asString()).isEqualTo("Norte centro");
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action IN ('branch.created', 'branch.renamed')",
                Integer.class, tenant)).isEqualTo(2);
    }

    @Test
    void aCodeTakenOrInvalidIsRefused() throws Exception {
        assertThat(status(mvc.perform(post("/branches").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"MATRIZ\",\"name\":\"Otra\"}")).andReturn())).isEqualTo(409);
        assertThat(status(mvc.perform(post("/branches").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"\",\"name\":\"\"}")).andReturn())).isEqualTo(422);
        assertThat(status(mvc.perform(put("/branches/" + Uuid7.next()).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"X\",\"name\":\"Otra\"}")).andReturn())).isEqualTo(404);
    }

    @Test
    void onlyTheOwnerManagesBranchesAndTheCashierSeesNoReport() throws Exception {
        assertThat(status(mvc.perform(post("/branches").with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"SUR\",\"name\":\"Sur\"}")).andReturn())).isEqualTo(403);
        assertThat(status(mvc.perform(put("/branches/" + mainBranch).with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"MATRIZ\",\"name\":\"Otra\"}")).andReturn())).isEqualTo(403);
        for (String path : new String[] {"/branches", "/branches/stock", "/transfers", "/branches/summary?from=2026-12-01&to=2026-12-31"}) {
            assertThat(status(mvc.perform(get(path).with(token(tenant, "cashier"))).andReturn())).as(path).isEqualTo(403);
        }
    }

    @Test
    void anotherBusinessSeesNoneOfTheseBranches() throws Exception {
        JsonNode list = JSON.readTree(mvc.perform(get("/branches").with(token(otherTenant, "owner"))).andReturn().getResponse().getContentAsString());
        assertThat(list).isEmpty();
        assertThat(status(mvc.perform(put("/branches/" + mainBranch).with(token(otherTenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"MATRIZ\",\"name\":\"Robada\"}")).andReturn())).isEqualTo(404);
    }

    @Test
    void theSummaryHasEveryBranchAndATotalAndRefusesAWideRange() throws Exception {
        JsonNode summary = JSON.readTree(mvc.perform(get("/branches/summary?from=2026-12-01&to=2026-12-31").with(token(tenant, "owner")))
                .andReturn().getResponse().getContentAsString());
        assertThat(summary.get("branches")).hasSize(1);
        assertThat(summary.get("total").get("salesCents").asLong()).isZero();

        assertThat(status(mvc.perform(get("/branches/summary?from=2024-01-01&to=2026-12-31").with(token(tenant, "owner"))).andReturn()))
                .isEqualTo(422);
    }

    @Test
    void theMainBranchCannotBeDeletedNorStopBeingMain() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> admin.update("DELETE FROM branch WHERE id = ?", mainBranch))
                .hasMessageContaining("never deleted");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> admin.update("UPDATE branch SET is_main = false WHERE id = ?", mainBranch))
                .hasMessageContaining("main branch");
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
