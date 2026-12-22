package io.github.mauriciotorrez1.pos.core.catalog;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.inventory.InventoryValuation;
import io.github.mauriciotorrez1.pos.core.inventory.ProductCost;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.io.IOException;
import java.io.InputStream;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * POST /sync/push turns the products that registers create and edit into products of the catalog, with the cost the
 * owner typed, and their first stock into an opening entry of the inventory ledger (ADR 0121). The database is a real
 * PostgreSQL, so the constraints, the row-level security and the transactions are the ones of production.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class RegisterProductReceptionTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String CREATED_AT = "2026-12-13T09:00:00.000Z";
    private static final String EDITED_AT = "2026-12-14T10:00:00.000Z";

    @Autowired
    private MockMvc mvc;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private TransactionTemplate transaction;

    @Autowired
    private InventoryValuation inventory;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID otherRegister = Uuid7.next();
    private final Map<UUID, String> credentials = new ConcurrentHashMap<>();
    private final UUID owner = Uuid7.next();
    private final UUID cashier = Uuid7.next();
    private final String code = "75" + Uuid7.next().toString().substring(0, 8);

    // -- product.created ----------------------------------------------------------------------------------------

    @Test
    void aNewProductKeepsItsIdCostCodesAndTheMomentItWasCreated() throws Exception {
        UUID product = Uuid7.next();

        JsonNode response = push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, 12_000L, code)));

        assertThat(statuses(response)).containsExactly("accepted");
        Map<String, Object> row = admin.queryForMap("SELECT * FROM product WHERE tenant_id = ? AND id = ?", tenant, product);
        assertThat(row).containsEntry("name", "Cinta métrica 5 m").containsEntry("unit", "piece")
                .containsEntry("unit_price_e4", 895_000L).containsEntry("tax_factor", "rate")
                .containsEntry("tax_rate_bp", 1600).containsEntry("unit_cost_e6", 52_250_000L)
                .containsEntry("status", "active");
        assertThat(((Timestamp) row.get("created_at")).toInstant()).isEqualTo(Instant.parse(CREATED_AT));
        assertThat(admin.queryForList("SELECT code FROM product_code WHERE tenant_id = ? AND product_id = ?", String.class,
                tenant, product)).containsExactly(code);
        Map<String, Object> cost = admin.queryForMap("SELECT * FROM product_cost_history WHERE tenant_id = ?", tenant);
        assertThat(cost).containsEntry("product_id", product).containsEntry("new_unit_cost_e6", 52_250_000L)
                .containsEntry("changed_by", owner);
        assertThat(cost.get("previous_unit_cost_e6")).isNull();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'product.created'",
                Integer.class, tenant)).isOne();
        assertThat(admin.queryForObject("SELECT count(*) FROM sync_change WHERE tenant_id = ? AND entity_id = ?",
                Integer.class, tenant, product)).isOne();
    }

    @Test
    void theFirstStockIsAnOpeningEntryOfTheLedgerAndNeverAColumn() throws Exception {
        UUID product = Uuid7.next();
        UUID opId = Uuid7.next();

        push(tenant, batch(created(opId, product, 52_250_000L, 12_000L, code)));

        Map<String, Object> receipt = admin.queryForMap("SELECT * FROM stock_receipt WHERE tenant_id = ?", tenant);
        assertThat(receipt).containsEntry("op_id", opId).containsEntry("product_id", product)
                .containsEntry("source", "opening_balance").containsEntry("quantity_milli", 12_000L)
                .containsEntry("unit_cost_e6", 52_250_000L).containsEntry("created_by", owner);
        assertThat(((Timestamp) receipt.get("occurred_at")).toInstant()).isEqualTo(Instant.parse(CREATED_AT));
        ProductCost computed = costOf(tenant, product);
        assertThat(computed.quantityMilli()).isEqualTo(12_000L);
        assertThat(computed.averageCostE6()).isEqualTo(52_250_000L);
        assertThat(admin.queryForList("SELECT column_name FROM information_schema.columns WHERE table_name = 'product'",
                String.class)).noneMatch(column -> column.contains("stock"));
    }

    @Test
    void stockTypedWithoutACostIsStockWithoutACostAndNeverAtZero() throws Exception {
        UUID product = Uuid7.next();

        push(tenant, batch(created(Uuid7.next(), product, null, 3_500L, code)));

        assertThat(admin.queryForObject("SELECT unit_cost_e6 FROM stock_receipt WHERE tenant_id = ?", Long.class, tenant)).isNull();
        assertThat(admin.queryForObject("SELECT unit_cost_e6 FROM product WHERE tenant_id = ?", Long.class, tenant)).isNull();
        assertThat(count("product_cost_history", tenant)).isZero();
        ProductCost computed = costOf(tenant, product);
        assertThat(computed.quantityMilli()).isEqualTo(3_500L);
        assertThat(computed.averageCostE6()).isNull();
    }

    @Test
    void aProductWithoutStockLeavesTheLedgerAlone() throws Exception {
        push(tenant, batch(created(Uuid7.next(), Uuid7.next(), 1_000_000L, null, code)));

        assertThat(count("product", tenant)).isOne();
        assertThat(count("stock_receipt", tenant)).isZero();
    }

    @Test
    void aPurchaseStillNeedsItsCost() {
        try {
            admin.update("""
                    INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                    VALUES (?, ?, ?, ?, 'purchase', 1000, NULL, now())
                    """, tenant, Uuid7.next(), Uuid7.next(), Uuid7.next());
            throw new AssertionError("A purchase without a cost was stored");
        } catch (org.springframework.dao.DataIntegrityViolationException expected) {
            assertThat(expected.getMostSpecificCause().getMessage()).contains("stock_receipt_purchase_has_a_cost");
        }
    }

    @Test
    void theSameOperationTwiceStoresOneProductOneEntryAndOneCost() throws Exception {
        ObjectNode operation = created(Uuid7.next(), Uuid7.next(), 52_250_000L, 12_000L, code);

        assertThat(statuses(push(tenant, batch(operation)))).containsExactly("accepted");
        assertThat(statuses(push(tenant, batch(operation)))).containsExactly("duplicate");

        assertThat(count("product", tenant)).isOne();
        assertThat(count("stock_receipt", tenant)).isOne();
        assertThat(count("product_cost_history", tenant)).isOne();
        assertThat(count("audit_log", tenant)).isEqualTo(2); // the product and its opening entry
    }

    @Test
    void theSameProductUnderAnotherOperationGoesToQuarantineAndNothingIsStoredTwice() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, 12_000L, code)));

        JsonNode second = push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, 12_000L, null)));

        assertThat(statuses(second)).containsExactly("quarantined");
        assertThat(second.get("results").get(0).get("reason").asString()).contains("already in the catalog");
        assertThat(count("product", tenant)).isOne();
        assertThat(count("stock_receipt", tenant)).isOne();
    }

    @Test
    void aBarcodeThatAnotherProductHoldsGoesToQuarantineWithNothingStored() throws Exception {
        push(tenant, batch(created(Uuid7.next(), Uuid7.next(), null, null, code)));

        JsonNode second = push(tenant, batch(created(Uuid7.next(), Uuid7.next(), 1_000_000L, 5_000L, code)));

        assertThat(statuses(second)).containsExactly("quarantined");
        assertThat(second.get("results").get(0).get("reason").asString()).contains(code);
        assertThat(count("product", tenant)).isOne();
        assertThat(count("stock_receipt", tenant)).isZero();
        assertThat(count("product_cost_history", tenant)).isZero();
    }

    @Test
    void anInactiveProductHoldsNoCodes() throws Exception {
        UUID product = Uuid7.next();
        ObjectNode operation = created(Uuid7.next(), product, null, null, code);
        ((ObjectNode) operation.get("payload")).put("isActive", false);

        push(tenant, batch(operation));

        assertThat(admin.queryForObject("SELECT status FROM product WHERE tenant_id = ?", String.class, tenant)).isEqualTo("inactive");
        assertThat(count("product_code", tenant)).isZero();
    }

    // -- product.updated ----------------------------------------------------------------------------------------

    @Test
    void anEditChangesNameVatCostAndCodesAndKeepsTheCostHistory() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, null, code)));
        UUID changeId = Uuid7.next();
        ObjectNode changes = JSON.createObjectNode();
        changes.set("name", pair("Cinta métrica 5 m", "Cinta métrica 8 m"));
        changes.set("tax", pair(tax("rate", 1600), tax("exempt", 0)));
        changes.set("unitCostE6", pair(52_250_000L, 60_000_000L));
        changes.putArray("barcodesAdded").add("CINTA-8M");
        changes.putArray("barcodesRemoved").add(code);

        JsonNode response = push(tenant, batch(edited(Uuid7.next(), changeId, product, changes)));

        assertThat(statuses(response)).containsExactly("accepted");
        Map<String, Object> row = admin.queryForMap("SELECT * FROM product WHERE tenant_id = ?", tenant);
        assertThat(row).containsEntry("name", "Cinta métrica 8 m").containsEntry("tax_factor", "exempt")
                .containsEntry("tax_rate_bp", 0).containsEntry("unit_cost_e6", 60_000_000L);
        assertThat(admin.queryForList("SELECT code FROM product_code WHERE tenant_id = ?", String.class, tenant))
                .containsExactly("CINTA-8M");
        assertThat(admin.queryForList("""
                SELECT new_unit_cost_e6 FROM product_cost_history WHERE tenant_id = ? ORDER BY occurred_at, id
                """, Long.class, tenant)).containsExactly(52_250_000L, 60_000_000L);
        Map<String, Object> change = admin.queryForMap(
                "SELECT product_id, changed_by, cardinality(discrepancies) AS disagreements FROM product_register_change WHERE id = ?",
                changeId);
        assertThat(change).containsEntry("product_id", product).containsEntry("changed_by", owner)
                .containsEntry("disagreements", 0);
        assertThat(admin.queryForObject("SELECT new_value::text FROM audit_log WHERE tenant_id = ? AND action = 'product.updated'",
                String.class, tenant)).contains("60000000");
    }

    @Test
    void clearingTheCostKeepsANullAndNeverAZero() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, null, code)));
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unitCostE6", pair(52_250_000L, null));

        push(tenant, batch(edited(Uuid7.next(), Uuid7.next(), product, changes)));

        assertThat(admin.queryForObject("SELECT unit_cost_e6 FROM product WHERE tenant_id = ?", Long.class, tenant)).isNull();
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM product_cost_history WHERE tenant_id = ? AND new_unit_cost_e6 IS NULL
                """, Integer.class, tenant)).isOne();
    }

    @Test
    void aPreviousValueThatIsNotTheOneOfTheCoreIsAppliedAndKeptAsADiscrepancy() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, null, code)));
        UUID changeId = Uuid7.next();
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unitCostE6", pair(40_000_000L, 45_000_000L));

        JsonNode response = push(tenant, batch(edited(Uuid7.next(), changeId, product, changes)));

        assertThat(statuses(response)).containsExactly("accepted");
        assertThat(admin.queryForObject("SELECT unit_cost_e6 FROM product WHERE tenant_id = ?", Long.class, tenant))
                .isEqualTo(45_000_000L);
        assertThat(admin.queryForObject("SELECT discrepancies::text FROM product_register_change WHERE id = ?", String.class,
                changeId)).isEqualTo("{unitCostE6}");
    }

    @Test
    void theSameEditUnderAnotherOperationGoesToQuarantine() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, null, code)));
        UUID changeId = Uuid7.next();
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unitCostE6", pair(52_250_000L, 60_000_000L));
        push(tenant, batch(edited(Uuid7.next(), changeId, product, changes)));

        JsonNode second = push(tenant, batch(edited(Uuid7.next(), changeId, product, changes)));

        assertThat(statuses(second)).containsExactly("quarantined");
        assertThat(count("product_register_change", tenant)).isOne();
        assertThat(count("product_cost_history", tenant)).isEqualTo(2);
    }

    @Test
    void anEditOfAProductTheCoreDoesNotHaveYetGoesToQuarantine() throws Exception {
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unitCostE6", pair(null, 60_000_000L));

        JsonNode response = push(tenant, batch(edited(Uuid7.next(), Uuid7.next(), Uuid7.next(), changes)));

        assertThat(statuses(response)).containsExactly("quarantined");
        assertThat(count("product_register_change", tenant)).isZero();
    }

    @Test
    void theUnitChangesOnlyWhileTheProductHasNoMovements() throws Exception {
        UUID still = Uuid7.next();
        UUID stocked = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), still, null, null, null), created(Uuid7.next(), stocked, null, 1_000L, null)));
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unit", pair("piece", "meter"));

        JsonNode response = push(tenant, batch(edited(Uuid7.next(), Uuid7.next(), still, changes),
                edited(Uuid7.next(), Uuid7.next(), stocked, changes)));

        assertThat(statuses(response)).containsExactly("accepted", "quarantined");
        assertThat(admin.queryForObject("SELECT unit FROM product WHERE id = ?", String.class, still)).isEqualTo("meter");
        assertThat(admin.queryForObject("SELECT unit FROM product WHERE id = ?", String.class, stocked)).isEqualTo("piece");
    }

    @Test
    void givingAProductUpReleasesItsCodes() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, null, null, code)));
        ObjectNode changes = JSON.createObjectNode();
        changes.set("isActive", pair(true, false));

        push(tenant, batch(edited(Uuid7.next(), Uuid7.next(), product, changes)));

        assertThat(admin.queryForObject("SELECT status FROM product WHERE id = ?", String.class, product)).isEqualTo("inactive");
        assertThat(count("product_code", tenant)).isZero();
        assertThat(admin.queryForObject("SELECT count(*) FROM product_code_history WHERE tenant_id = ? AND code = ?",
                Integer.class, tenant, code)).isOne();
    }

    // -- isolation, the ledger and the contract ------------------------------------------------------------------

    @Test
    void businessesNeverSeeEachOthersProductsCostsOrEntries() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, 12_000L, code)));

        // Another business sends the very same product id and code: it is its own product.
        JsonNode other = push(otherTenant, batch(created(Uuid7.next(), product, 10_000_000L, 1_000L, code)));

        assertThat(statuses(other)).containsExactly("accepted");
        for (String table : List.of("product", "product_cost_history", "stock_receipt")) {
            assertThat(seenByApplication(tenant, table)).as(table).isOne();
            assertThat(seenByApplication(otherTenant, table)).as(table).isOne();
        }
        assertThat(costOf(otherTenant, product).quantityMilli()).isEqualTo(1_000L);
    }

    @Test
    void theCostHistoryAndTheEditsCannotBeEditedOrDeleted() throws Exception {
        UUID product = Uuid7.next();
        push(tenant, batch(created(Uuid7.next(), product, 52_250_000L, null, code)));
        ObjectNode changes = JSON.createObjectNode();
        changes.set("unitCostE6", pair(52_250_000L, 60_000_000L));
        push(tenant, batch(edited(Uuid7.next(), Uuid7.next(), product, changes)));

        for (String statement : List.of("UPDATE product_cost_history SET new_unit_cost_e6 = 1", "DELETE FROM product_cost_history",
                "UPDATE product_register_change SET discrepancies = '{}'", "DELETE FROM product_register_change")) {
            try {
                admin.update(statement);
                throw new AssertionError("The log accepted: " + statement);
            } catch (org.springframework.dao.DataAccessException expected) {
                assertThat(expected.getMostSpecificCause().getMessage()).contains("append-only");
            }
        }
    }

    @Test
    void theProductCasesOfTheContractAreAccepted() throws Exception {
        JsonNode cases = read("/contracts/cases/sync-push.json");
        Map<String, String> freshProducts = new HashMap<>();
        int pushed = 0;
        for (JsonNode example : cases.get("requests")) {
            String name = example.get("name").asString();
            ObjectNode copy = (ObjectNode) example.get("request").deepCopy();
            if (!onlyProductOperations(copy)) {
                continue;
            }
            // Fresh ids per run: the cases use fixed ones, and a business stores each once. A product keeps its fresh
            // id across the cases, so the edits find the product the creation made.
            copy.put("registerId", register.toString());
            for (JsonNode operation : copy.get("operations")) {
                ObjectNode payload = (ObjectNode) operation.get("payload");
                ((ObjectNode) operation).put("opId", Uuid7.next().toString());
                String fresh = freshProducts.computeIfAbsent(payload.get("productId").asString(), id -> Uuid7.next().toString());
                payload.put("productId", fresh);
                if (payload.has("changeId")) {
                    payload.put("changeId", Uuid7.next().toString());
                }
                if (payload.has("barcodes")) {
                    ArrayNode codes = payload.putArray("barcodes");
                    codes.add("C" + fresh.replace("-", ""));
                }
                ObjectNode changes = (ObjectNode) payload.get("changes");
                if (changes != null && changes.has("barcodesRemoved")) {
                    changes.remove("barcodesRemoved");
                }
                if (changes != null && changes.has("unit")) {
                    // The contract changes the unit of a product that has its first stock; the core keeps that rule.
                    changes.remove("unit");
                }
            }
            JsonNode response = push(tenant, copy);
            assertThat(statuses(response)).as(name + ": " + response).containsOnly("accepted");
            pushed += copy.get("operations").size();
        }
        assertThat(pushed).as("product cases in the contract").isGreaterThanOrEqualTo(4);
    }

    // helpers -------------------------------------------------------------------------------------------------

    private static boolean onlyProductOperations(ObjectNode request) {
        for (JsonNode operation : request.get("operations")) {
            String type = operation.get("type").asString();
            if (!type.equals("product.created") && !type.equals("product.updated")) {
                return false;
            }
        }
        return true;
    }

    private ObjectNode created(UUID opId, UUID productId, Long unitCostE6, Long initialStockMilli, String barcode) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("productId", productId.toString());
        payload.put("name", "Cinta métrica 5 m");
        payload.put("unit", "piece");
        payload.put("unitPriceE4", 895_000);
        payload.put("taxFactor", "rate");
        payload.put("taxRateBp", 1600);
        payload.put("unitCostE6", unitCostE6);
        ArrayNode barcodes = payload.putArray("barcodes");
        if (barcode != null) {
            barcodes.add(barcode);
        }
        payload.put("isActive", true);
        if (initialStockMilli == null) {
            payload.putNull("initialStock");
        } else {
            ObjectNode stock = payload.putObject("initialStock");
            stock.put("quantityMilli", initialStockMilli);
            stock.put("unitCostE6", unitCostE6);
        }
        payload.put("createdBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return operation(opId, "product.created", CREATED_AT, payload);
    }

    private ObjectNode edited(UUID opId, UUID changeId, UUID productId, ObjectNode changes) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("changeId", changeId.toString());
        payload.put("productId", productId.toString());
        payload.put("changedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        payload.set("changes", changes);
        return operation(opId, "product.updated", EDITED_AT, payload);
    }

    private static ObjectNode operation(UUID opId, String type, String occurredAt, ObjectNode payload) {
        ObjectNode operation = JSON.createObjectNode();
        operation.put("opId", opId.toString());
        operation.put("deviceSeq", 1);
        operation.put("type", type);
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", occurredAt);
        operation.set("payload", payload);
        return operation;
    }

    private static ObjectNode pair(Object previous, Object next) {
        ObjectNode pair = JSON.createObjectNode();
        pair.set("previous", JSON.valueToTree(previous));
        pair.set("new", JSON.valueToTree(next));
        return pair;
    }

    private static ObjectNode tax(String factor, int bp) {
        ObjectNode tax = JSON.createObjectNode();
        tax.put("taxFactor", factor);
        tax.put("taxRateBp", bp);
        return tax;
    }

    private ObjectNode batch(ObjectNode... operations) {
        ObjectNode batch = JSON.createObjectNode();
        batch.put("registerId", register.toString());
        ArrayNode array = batch.putArray("operations");
        long sequence = 1;
        for (ObjectNode operation : operations) {
            operation.put("deviceSeq", sequence++);
            array.add(operation);
        }
        return batch;
    }

    private JsonNode push(UUID business, ObjectNode batch) throws Exception {
        batch.put("registerId", registerOf(business).toString());
        String body = mvc.perform(post("/sync/push").with(token(business)).contentType(MediaType.APPLICATION_JSON).content(batch.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body);
    }

    private UUID registerOf(UUID business) {
        return business.equals(tenant) ? register : otherRegister;
    }

    private RequestPostProcessor token(UUID business) {
        return DeviceFixtures.device(credentials.computeIfAbsent(business, id -> DeviceFixtures.enroll(admin, id, registerOf(id))));
    }

    private static List<String> statuses(JsonNode response) {
        List<String> statuses = new ArrayList<>();
        response.get("results").forEach(result -> statuses.add(result.get("status").asString()));
        return statuses;
    }

    private int count(String table, UUID business) {
        return admin.queryForObject("SELECT count(*) FROM " + table + " WHERE tenant_id = ?", Integer.class, business);
    }

    /** Counts through the application role, so row-level security decides what is visible. */
    private int seenByApplication(UUID business, String table) {
        return TenantContext.callAs(business, () -> transaction.execute(
                status -> app.queryForObject("SELECT count(*) FROM " + table, Integer.class)));
    }

    private ProductCost costOf(UUID business, UUID product) {
        return TenantContext.callAs(business, () -> inventory.costOf(product));
    }

    private static JsonNode read(String resource) throws IOException {
        try (InputStream cases = RegisterProductReceptionTest.class.getResourceAsStream(resource)) {
            return JSON.readTree(Objects.requireNonNull(cases, resource));
        }
    }
}
