package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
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
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Tables, kitchen stations and prescriptions (F4-19, F4-21, ADR 0158) over the real HTTP layer, permissions and
 * PostgreSQL with row-level security: the owner turns modules on and draws the map, a register reads its setup whole,
 * and a completed sale keeps its table and the prescriptions of its lines, which the owner reads in the report.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class DiningAndPrescriptionsSyncTest {

    private static final String OCCURRED_AT = "2026-12-20T18:00:00.000Z";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID otherRegister = Uuid7.next();
    private final UUID owner = Uuid7.next();
    private String credential;
    private String otherCredential;
    private UUID branch;

    @BeforeEach
    void seed() {
        credential = DeviceFixtures.enroll(admin, tenant, register);
        otherCredential = DeviceFixtures.enroll(admin, otherTenant, otherRegister);
        branch = admin.queryForObject("SELECT branch_id FROM register WHERE id = ?", UUID.class, register);
    }

    @Test
    void everyModuleStartsOffAndOnlyTheOwnerTurnsOneOn() throws Exception {
        JsonNode modules = read(get("/business/modules").with(token(tenant, "manager")));
        assertThat(modules.get("dining").asBoolean()).isFalse();
        assertThat(modules.get("pharmacy").asBoolean()).isFalse();

        assertThat(status(put("/business/modules/dining").with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"))).isEqualTo(403);
        assertThat(status(get("/business/modules").with(token(tenant, "cashier")))).isEqualTo(403);
        assertThat(status(put("/business/modules/kitchen").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"))).isEqualTo(422);

        JsonNode after = read(put("/business/modules/dining").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"));
        assertThat(after.get("dining").asBoolean()).isTrue();
        assertThat(read(get("/business/modules").with(token(otherTenant, "owner"))).get("dining").asBoolean())
                .as("another business keeps its own").isFalse();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'business_module.set'", Integer.class, tenant))
                .isEqualTo(1);
    }

    @Test
    void theFreePlanCannotTurnTheModulesOnButKeepsOnesAlreadyOn() throws Exception {
        admin.update("INSERT INTO tenant_plan (tenant_id, plan) VALUES (?, 'free')", tenant);
        admin.update("INSERT INTO tenant_plan (tenant_id, plan) VALUES (?, 'basic')", otherTenant);

        JsonNode free = read(get("/business/modules/available").with(token(tenant, "manager")));
        assertThat(free.get("plan").asString()).isEqualTo("free");
        assertThat(free.get("available").get("dining").asBoolean()).isFalse();
        assertThat(free.get("available").get("pharmacy").asBoolean()).isFalse();
        JsonNode basic = read(get("/business/modules/available").with(token(otherTenant, "owner")));
        assertThat(basic.get("available").get("dining").asBoolean()).isTrue();
        assertThat(basic.get("available").get("pharmacy").asBoolean()).isTrue();

        var refused = mvc.perform(put("/business/modules/dining").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}")).andReturn().getResponse();
        assertThat(refused.getStatus()).isEqualTo(402);
        assertThat(JSON.readTree(refused.getContentAsString()).get("code").asString()).isEqualTo("plan_module_unavailable");
        assertThat(read(get("/business/modules").with(token(tenant, "owner"))).get("dining").asBoolean()).isFalse();
        assertThat(status(put("/business/modules/pharmacy").with(token(otherTenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"))).isEqualTo(200);

        // Turned on before the plans counted it: it stays on, the register still gets it, and it can be turned off.
        admin.update("INSERT INTO business_module (tenant_id, module, enabled, updated_by) VALUES (?, 'pharmacy', true, ?)", tenant, owner);
        assertThat(read(get("/business/modules").with(token(tenant, "owner"))).get("pharmacy").asBoolean()).isTrue();
        assertThat(status(put("/business/modules/pharmacy").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"))).as("already on").isEqualTo(200);
        assertThat(status(put("/business/modules/pharmacy").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":false}"))).isEqualTo(200);
        assertThat(status(put("/business/modules/pharmacy").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}"))).as("once off, the plan decides").isEqualTo(402);
    }

    @Test
    void theOwnerDrawsTheMapAndTheRegisterReadsOnlyItsActiveTablesAndStations() throws Exception {
        UUID tableOne = createTable("Mesa 1", null, 0, 0);
        UUID terrace = createTable("Terraza 1", "Terraza", 11, 7);
        assertThat(status(post("/dining/tables").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(tableBody("mesa 1", null, 3, 3)))).as("the same name in the branch").isEqualTo(422);
        assertThat(status(post("/dining/tables").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(tableBody("Mesa 2", null, 0, 0)))).as("the same cell").isEqualTo(422);
        assertThat(status(post("/dining/tables").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(tableBody("Mesa 3", null, 12, 0)))).as("outside the grid").isEqualTo(422);
        assertThat(status(put("/dining/tables/" + terrace).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"active\":false}"))).isEqualTo(200);

        UUID crepe = createProduct("Crepa de fresa");
        JsonNode kitchen = read(post("/dining/stations").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"Cocina\"}"));
        read(post("/dining/stations").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"Barra\"}"));
        assertThat(status(put("/dining/stations/" + kitchen.get("id").asString()).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"productIds\":[\"" + crepe + "\"]}"))).isEqualTo(200);
        assertThat(status(put("/dining/stations/" + kitchen.get("id").asString()).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"productIds\":[\"" + Uuid7.next() + "\"]}"))).as("a product of no one").isEqualTo(422);

        JsonNode setup = JSON.readTree(mvc.perform(get("/sync/business-setup").with(DeviceFixtures.device(credential)))
                .andReturn().getResponse().getContentAsString());
        assertThat(setup.get("tables")).hasSize(1);
        assertThat(setup.get("tables").get(0).get("id").asString()).isEqualTo(tableOne.toString());
        assertThat(setup.get("tables").get(0).get("area").isNull()).isTrue();
        assertThat(setup.get("stations")).hasSize(2);
        assertThat(setup.get("stations").get(0).get("name").asString()).isEqualTo("Cocina");
        assertThat(setup.get("stations").get(0).get("productIds").get(0).asString()).isEqualTo(crepe.toString());
        assertThat(setup.get("modules").get("dining").asBoolean()).isFalse();

        JsonNode other = JSON.readTree(mvc.perform(get("/sync/business-setup").with(DeviceFixtures.device(otherCredential)))
                .andReturn().getResponse().getContentAsString());
        assertThat(other.get("tables")).as("another business sees none of these tables").isEmpty();
        assertThat(other.get("stations")).isEmpty();
        assertThat(status(get("/dining/tables?branchId=" + branch).with(token(tenant, "cashier")))).isEqualTo(403);
        assertThat(status(post("/dining/stations").with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"Postres\"}"))).isEqualTo(403);
    }

    @Test
    void aProductKeepsItsPrescriptionRuleAndAnOlderRegisterLeavesIt() throws Exception {
        UUID antibiotic = createProduct("Amoxicilina 500 mg");

        assertThat(push(controlsSet(antibiotic, "retained"))).isEqualTo("accepted");
        assertThat(admin.queryForObject("SELECT prescription FROM product WHERE tenant_id = ? AND id = ?", String.class, tenant, antibiotic))
                .isEqualTo("retained");
        JsonNode published = JSON.readTree(admin.queryForObject("""
                SELECT payload::text FROM sync_change WHERE tenant_id = ? AND entity_id = ? ORDER BY seq DESC LIMIT 1
                """, String.class, tenant, antibiotic));
        assertThat(published.get("prescription").asString()).isEqualTo("retained");

        assertThat(push(controlsSet(antibiotic, null))).as("a register before 0.2.47").isEqualTo("accepted");
        assertThat(admin.queryForObject("SELECT prescription FROM product WHERE tenant_id = ? AND id = ?", String.class, tenant, antibiotic))
                .isEqualTo("retained");
    }

    @Test
    void aSaleKeepsItsTableAndThePrescriptionsTheOwnerReads() throws Exception {
        UUID saleId = Uuid7.next();
        UUID cashier = Uuid7.next();
        ObjectNode sale = sale(saleId, cashier);
        ObjectNode medicine = line(sale, Uuid7.next(), "Amoxicilina 500 mg", 15_000);
        medicine.putObject("prescription").put("doctorName", "Dra. Laura Méndez").put("doctorLicense", "12345678")
                .put("issuedOn", "2026-12-18").put("folio", "RX-42").put("retained", true);
        line(sale, Uuid7.next(), "Agua 1 L", 2_000);
        UUID order = Uuid7.next();
        sale.putObject("dining").put("orderId", order.toString()).put("tableId", Uuid7.next().toString())
                .put("tableName", "Mesa 4").put("covers", 3);

        assertThat(push(SyncFixtures.operation(Uuid7.next(), "sale.completed", sale))).isEqualTo("accepted");

        assertThat(admin.queryForMap("SELECT table_name, covers, order_id FROM sale_dining WHERE tenant_id = ? AND sale_id = ?", tenant, saleId))
                .containsEntry("table_name", "Mesa 4").containsEntry("covers", 3).containsEntry("order_id", order);
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_line_prescription WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(1);

        JsonNode report = read(get("/reports/controlled-sales?from=2026-12-20&to=2026-12-20").with(token(tenant, "owner")));
        assertThat(report).hasSize(1);
        assertThat(report.get(0).get("doctorLicense").asString()).isEqualTo("12345678");
        assertThat(report.get(0).get("retained").asBoolean()).isTrue();
        assertThat(report.get(0).get("productName").asString()).isEqualTo("Amoxicilina 500 mg");
        assertThat(read(get("/reports/controlled-sales?from=2026-12-20&to=2026-12-20").with(token(otherTenant, "owner"))))
                .as("another business").isEmpty();
        assertThat(status(get("/reports/controlled-sales?from=2026-12-20&to=2026-12-20").with(token(tenant, "manager")))).isEqualTo(403);
        assertThat(status(get("/reports/controlled-sales?from=2026-12-20&to=2026-12-01").with(token(tenant, "owner")))).isEqualTo(422);

        assertThatThrownBy(() -> admin.update("UPDATE sale_dining SET covers = 1 WHERE tenant_id = ?", tenant)).hasMessageContaining("append-only");
        assertThatThrownBy(() -> admin.update("DELETE FROM sale_line_prescription WHERE tenant_id = ?", tenant)).hasMessageContaining("append-only");
    }

    private UUID createTable(String name, String area, int x, int y) throws Exception {
        JsonNode created = read(post("/dining/tables").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(tableBody(name, area, x, y)));
        return UUID.fromString(created.get("id").asString());
    }

    private String tableBody(String name, String area, int x, int y) {
        ObjectNode body = JSON.createObjectNode().put("branchId", branch.toString()).put("name", name).put("seats", 4).put("x", x).put("y", y);
        if (area != null) {
            body.put("area", area);
        }
        return body.toString();
    }

    private UUID createProduct(String name) throws Exception {
        UUID productId = Uuid7.next();
        ObjectNode payload = JSON.createObjectNode();
        payload.put("productId", productId.toString());
        payload.put("name", name);
        payload.put("unit", "piece");
        payload.put("unitPriceE4", 600_000);
        payload.put("taxFactor", "rate");
        payload.put("taxRateBp", 1600);
        payload.putNull("unitCostE6");
        payload.putArray("barcodes");
        payload.put("isActive", true);
        payload.putNull("initialStock");
        payload.put("createdBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "product.created", payload))).isEqualTo("accepted");
        return productId;
    }

    private ObjectNode controlsSet(UUID productId, String prescription) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("changeId", Uuid7.next().toString());
        payload.put("productId", productId.toString());
        payload.put("tracking", "none");
        payload.put("ageRestricted", false);
        if (prescription != null) {
            payload.put("prescription", prescription);
        }
        payload.put("changedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return SyncFixtures.operation(Uuid7.next(), "product.controls_set", payload);
    }

    private static ObjectNode sale(UUID saleId, UUID cashierId) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", 9);
        payload.putNull("cashSessionId");
        payload.put("cashierId", cashierId.toString());
        payload.put("completedAt", OCCURRED_AT);
        payload.put("subtotalCents", 0);
        payload.put("taxCents", 0);
        payload.put("totalCents", 0);
        payload.putArray("lines");
        payload.putArray("payments");
        return payload;
    }

    /** One piece of an exempt product, paid in cash, keeping the totals adding up. */
    private static ObjectNode line(ObjectNode sale, UUID productId, String name, long totalCents) {
        ArrayNode lines = (ArrayNode) sale.get("lines");
        ObjectNode line = lines.addObject();
        line.put("id", Uuid7.next().toString());
        line.put("lineNumber", lines.size());
        line.put("productId", productId.toString());
        line.put("productName", name);
        line.put("unit", "piece");
        line.put("quantityMilli", 1000);
        line.put("unitPriceE4", totalCents * 100);
        line.put("taxFactor", "exempt");
        line.put("taxRateBp", 0);
        line.put("subtotalCents", totalCents);
        line.put("taxCents", 0);
        line.put("lineTotalCents", totalCents);
        long total = sale.get("totalCents").asLong() + totalCents;
        sale.put("subtotalCents", total);
        sale.put("totalCents", total);
        ObjectNode payment = ((ArrayNode) sale.get("payments")).addObject();
        payment.put("id", Uuid7.next().toString());
        payment.put("method", "cash");
        payment.put("amountCents", totalCents);
        payment.putNull("reference");
        return line;
    }

    private String push(ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(register, operation).toString()))
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }

    private JsonNode read(org.springframework.test.web.servlet.RequestBuilder request) throws Exception {
        MvcResult result = mvc.perform(request).andReturn();
        assertThat(result.getResponse().getStatus()).as(result.getResponse().getContentAsString()).isBetween(200, 201);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private int status(org.springframework.test.web.servlet.RequestBuilder request) throws Exception {
        return mvc.perform(request).andReturn().getResponse().getStatus();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
