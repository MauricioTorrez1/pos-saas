package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.security.FakeIdentityProviderConfiguration;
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

/**
 * The limits of a plan against a real PostgreSQL with row-level security (F4-03, ADR 0156): the admin actions that add
 * a branch, a register, a person or a product are refused with {@code 402} once the plan is full, while the sales of a
 * business over its plan, and the enrollment of a register with a key issued before, keep going through. A business
 * without a plan row has no limits, and one business never counts what another has.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import({PostgresTestConfiguration.class, FakeIdentityProviderConfiguration.class})
class PlanLimitsTest {

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private String credential;
    private JwtRequestPostProcessor owner;
    private UUID branch;

    @BeforeEach
    void seedAFreeBusinessWithOneBranchAndOneRegister() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Heladería de prueba')", tenant);
        credential = DeviceFixtures.enroll(admin, tenant, register);
        branch = admin.queryForObject("SELECT id FROM branch WHERE tenant_id = ?", UUID.class, tenant);
        admin.update("INSERT INTO tenant_plan (tenant_id, plan) VALUES (?, 'free')", tenant);
        owner = token(tenant, "owner");
    }

    @Test
    void aFreeBusinessCannotAddASecondBranchOrRegisterAndIsToldWhy() throws Exception {
        MockHttpServletResponse branchRefused = createBranch(owner, "NORTE");
        MockHttpServletResponse registerRefused = issueKey("T2");

        assertThat(branchRefused.getStatus()).isEqualTo(402);
        JsonNode problem = JSON.readTree(branchRefused.getContentAsString());
        assertThat(problem.get("code").asString()).isEqualTo("plan_limit_reached");
        assertThat(problem.get("resource").asString()).isEqualTo("branches");
        assertThat(problem.get("limit").asInt()).isEqualTo(1);
        assertThat(problem.get("used").asInt()).isEqualTo(1);
        assertThat(problem.get("plan").asString()).isEqualTo("free");
        assertThat(registerRefused.getStatus()).isEqualTo(402);
        assertThat(JSON.readTree(registerRefused.getContentAsString()).get("resource").asString()).isEqualTo("registers");
        assertThat(admin.queryForObject("SELECT count(*) FROM branch WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT count(*) FROM enrollment_code WHERE tenant_id = ?", Integer.class, tenant)).isZero();
    }

    @Test
    void theThirdPersonInvitedIsTheLastAFreeBusinessTakes() throws Exception {
        assertThat(invite("una").getStatus()).isEqualTo(201);
        assertThat(invite("dos").getStatus()).isEqualTo(201);

        MockHttpServletResponse refused = invite("tres");

        assertThat(refused.getStatus()).isEqualTo(402);
        assertThat(JSON.readTree(refused.getContentAsString()).get("resource").asString()).isEqualTo("users");
    }

    @Test
    void theCatalogStopsAtTheLimitButTheSalesKeepComing() throws Exception {
        admin.update("""
                INSERT INTO product (tenant_id, id, name, unit, idempotency_key)
                SELECT ?, uuid_v7(), 'Producto ' || g, 'piece', gen_random_uuid() FROM generate_series(1, 1000) g
                """, tenant);

        MockHttpServletResponse refused = mvc.perform(post("/products").with(owner).header("Idempotency-Key", Uuid7.next().toString())
                .contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"Cono doble\",\"unit\":\"piece\"}")).andReturn().getResponse();

        assertThat(refused.getStatus()).isEqualTo(402);
        assertThat(JSON.readTree(refused.getContentAsString()).get("resource").asString()).isEqualTo("products");
        assertThat(push(credential, register, SyncFixtures.sale(Uuid7.next()))).isEqualTo("accepted");
    }

    @Test
    void aBusinessOverItsPlanKeepsSellingFromEveryRegisterAndThePanelShowsItExceeded() throws Exception {
        UUID second = Uuid7.next();
        String secondCredential = DeviceFixtures.enroll(admin, tenant, second);

        assertThat(push(credential, register, SyncFixtures.sale(Uuid7.next()))).isEqualTo("accepted");
        assertThat(push(secondCredential, second, SyncFixtures.sale(Uuid7.next()))).isEqualTo("accepted");
        JsonNode plan = JSON.readTree(mvc.perform(get("/plan").with(owner)).andReturn().getResponse().getContentAsString());
        assertThat(plan.get("plan").asString()).isEqualTo("free");
        assertThat(plan.get("usage").get("registers").get("used").asInt()).isEqualTo(2);
        assertThat(plan.get("usage").get("registers").get("exceeded").asBoolean()).isTrue();
        assertThat(plan.get("usage").get("branches").get("exceeded").asBoolean()).isFalse();
        assertThat(plan.get("catalog")).hasSize(3);
    }

    @Test
    void aKeyIssuedBeforeADowngradeStillEnrollsItsRegister() throws Exception {
        admin.update("UPDATE tenant_plan SET plan = 'basic' WHERE tenant_id = ?", tenant);
        MockHttpServletResponse issued = issueKey("T2");
        assertThat(issued.getStatus()).isEqualTo(201);
        String key = JSON.readTree(issued.getContentAsString()).get("code").asString();
        admin.update("UPDATE tenant_plan SET plan = 'free' WHERE tenant_id = ?", tenant);

        MockHttpServletResponse enrolled = mvc.perform(post("/registers/enroll").contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"" + key + "\",\"requestId\":\"" + Uuid7.next() + "\"}")).andReturn().getResponse();

        assertThat(enrolled.getStatus()).isBetween(200, 201);
    }

    @Test
    void aBusinessWithoutAPlanRowHasNoLimitsAndNoBusinessCountsAnother() throws Exception {
        UUID internal = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Tlapalería')", internal);
        admin.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, ?, 'MATRIZ', 'Matriz')", Uuid7.next(), internal);
        JwtRequestPostProcessor family = token(internal, "owner");

        assertThat(createBranch(family, "NORTE").getStatus()).isEqualTo(201);
        assertThat(createBranch(family, "SUR").getStatus()).isEqualTo(201);
        JsonNode plan = JSON.readTree(mvc.perform(get("/plan").with(family)).andReturn().getResponse().getContentAsString());
        assertThat(plan.get("plan").asString()).isEqualTo("internal");
        assertThat(plan.get("usage").get("branches").get("used").asInt()).isEqualTo(3);
        assertThat(plan.get("usage").get("branches").get("limit").isNull()).isTrue();
        JsonNode free = JSON.readTree(mvc.perform(get("/plan").with(owner)).andReturn().getResponse().getContentAsString());
        assertThat(free.get("usage").get("branches").get("used").asInt()).as("the other business is not counted").isEqualTo(1);
    }

    @Test
    void onlyTheOwnerSeesThePlan() throws Exception {
        assertThat(mvc.perform(get("/plan").with(token(tenant, "manager"))).andReturn().getResponse().getStatus()).isEqualTo(403);
    }

    private MockHttpServletResponse createBranch(JwtRequestPostProcessor who, String code) throws Exception {
        return mvc.perform(post("/branches").with(who).contentType(MediaType.APPLICATION_JSON)
                .content("{\"code\":\"" + code + "\",\"name\":\"Sucursal " + code + "\"}")).andReturn().getResponse();
    }

    private MockHttpServletResponse issueKey(String registerCode) throws Exception {
        return mvc.perform(post("/registers/enrollment-codes").with(owner).contentType(MediaType.APPLICATION_JSON)
                .content("{\"branchId\":\"" + branch + "\",\"registerCode\":\"" + registerCode + "\",\"registerName\":\"Caja 2\"}"))
                .andReturn().getResponse();
    }

    private MockHttpServletResponse invite(String name) throws Exception {
        return mvc.perform(post("/users/invitations").with(owner).header("Idempotency-Key", Uuid7.next().toString())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + name + "-" + Uuid7.next() + "@example.com\",\"displayName\":\"" + name + "\",\"role\":\"cashier\"}"))
                .andReturn().getResponse();
    }

    private String push(String deviceCredential, UUID registerId, tools.jackson.databind.node.ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(deviceCredential))
                .contentType(MediaType.APPLICATION_JSON).content(batch(registerId, operation).toString()))
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
