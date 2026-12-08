package io.github.mauriciotorrez1.pos.core.purchasing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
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

/**
 * POST /sync/push stores the suppliers, their codes, the orders sent and the reorder levels that a register uploads
 * (F2-11, F2-12, ADR 0089), audits them in the same transaction and announces the suppliers to every register through
 * GET /sync/pull. The database is a real PostgreSQL, so the constraints and the row-level security are the ones of
 * production.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class PurchasingReceptionTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String OCCURRED_AT = "2026-12-05T17:00:00.000Z";

    @Autowired
    private MockMvc mvc;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private TransactionTemplate transaction;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID otherRegister = Uuid7.next();
    private final Map<UUID, String> credentials = new ConcurrentHashMap<>();
    private final AtomicLong deviceSeq = new AtomicLong();
    private final UUID owner = Uuid7.next();
    private final UUID supplier = Uuid7.next();
    private final UUID product = Uuid7.next();

    @Test
    void aSupplierWithItsTermsIsStoredAuditedAndAnnouncedToTheRegisters() throws Exception {
        JsonNode response = push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, 3)));

        assertThat(statuses(response)).containsExactly("accepted");
        Map<String, Object> row = admin.queryForMap("SELECT * FROM supplier WHERE tenant_id = ?", tenant);
        assertThat(row).containsEntry("name", "Ferretera del Centro").containsEntry("payment_terms_days", 30)
                .containsEntry("lead_time_days", 3).containsEntry("revision", 1L).containsEntry("authorized_by", owner);
        assertThat(admin.queryForObject("SELECT action FROM audit_log WHERE tenant_id = ?", String.class, tenant)).isEqualTo("supplier.upsert");

        JsonNode page = pull(tenant);
        JsonNode change = page.get("changes").get(0);
        assertThat(change.get("entityType").asString()).isEqualTo("supplier");
        assertThat(change.get("entityId").asString()).isEqualTo(supplier.toString());
        assertThat(change.get("payload").get("paymentTermsDays").asInt()).isEqualTo(30);
        assertThat(change.get("payload").get("leadTimeDays").asInt()).isEqualTo(3);
    }

    @Test
    void aSupplierFromARegisterThatDoesNotSendTermsHasCashOnDeliveryAndNoDeliveryTime() throws Exception {
        ObjectNode payload = supplier(supplier, "Ferretera del Centro", 1, 30, 3);
        payload.remove("paymentTermsDays");
        payload.remove("leadTimeDays");

        assertThat(statuses(push(tenant, op("supplier.upserted", payload)))).containsExactly("accepted");
        Map<String, Object> row = admin.queryForMap("SELECT payment_terms_days, lead_time_days FROM supplier WHERE tenant_id = ?", tenant);
        assertThat(row.get("payment_terms_days")).isEqualTo(0);
        assertThat(row.get("lead_time_days")).isNull();
    }

    @Test
    void anOlderRevisionChangesNothingAndIsNotAnnouncedAgain() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 3, 30, 3)));
        JsonNode response = push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera Vieja", 2, 0, null)));

        assertThat(statuses(response)).containsExactly("accepted");
        assertThat(admin.queryForObject("SELECT name FROM supplier WHERE tenant_id = ?", String.class, tenant)).isEqualTo("Ferretera del Centro");
        assertThat(count("audit_log", tenant)).isOne();
        assertThat(pull(tenant).get("changes")).hasSize(1);
    }

    @Test
    void aNameAnotherSupplierHasIsKeptForReviewAndChangesNothing() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        JsonNode response = push(tenant, op("supplier.upserted", supplier(Uuid7.next(), "FERRETERA DEL CENTRO", 1, 0, null)));

        assertThat(statuses(response)).containsExactly("quarantined");
        assertThat(count("supplier", tenant)).isOne();
    }

    @Test
    void theCodesOfASupplierForAProductAreReplacedAsAWholeList() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        push(tenant, op("supplier_product.upserted", codes(supplier, product, "CM-5", "000123")));
        push(tenant, op("supplier_product.upserted", codes(supplier, product, "CM-6")));

        assertThat(admin.queryForList("SELECT supplier_code FROM supplier_product_code WHERE tenant_id = ?", String.class, tenant))
                .containsExactly("CM-6");
        push(tenant, op("supplier_product.upserted", codes(supplier, product)));
        assertThat(count("supplier_product_code", tenant)).isZero();
    }

    @Test
    void codesOfASupplierTheCoreDoesNotKnowAreKeptForReview() throws Exception {
        JsonNode response = push(tenant, op("supplier_product.upserted", codes(Uuid7.next(), product, "CM-5")));

        assertThat(statuses(response)).containsExactly("quarantined");
        assertThat(count("supplier_product_code", tenant)).isZero();
    }

    @Test
    void aSentOrderIsStoredOnceWithItsLinesAndCannotBeEdited() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        UUID orderId = Uuid7.next();
        ObjectNode order = order(orderId, 7, 50_000_000L, 2_000);

        assertThat(statuses(push(tenant, op("purchase_order.sent", order)))).containsExactly("accepted");
        assertThat(admin.queryForMap("SELECT folio, total_cents, register_id FROM purchase_order WHERE tenant_id = ?", tenant))
                .containsEntry("folio", 7).containsEntry("total_cents", 10_000L).containsEntry("register_id", register);
        assertThat(count("purchase_order_line", tenant)).isOne();
        // The same order under another operation is not stored twice.
        assertThat(statuses(push(tenant, op("purchase_order.sent", order)))).containsExactly("quarantined");
        assertThat(count("purchase_order", tenant)).isOne();

        for (String statement : List.of("UPDATE purchase_order SET folio = 8", "DELETE FROM purchase_order_line")) {
            try {
                admin.update(statement);
                throw new AssertionError("The order accepted: " + statement);
            } catch (org.springframework.dao.DataAccessException expected) {
                assertThat(expected.getMostSpecificCause().getMessage()).contains("append-only");
            }
        }
    }

    @Test
    void anOrderWhoseTotalIsNotTheSumOfItsLinesIsKeptForReview() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        ObjectNode order = order(Uuid7.next(), 7, 50_000_000L, 2_000);
        order.put("totalCents", 9_999);

        assertThat(statuses(push(tenant, op("purchase_order.sent", order)))).containsExactly("quarantined");
        assertThat(count("purchase_order", tenant)).isZero();
    }

    @Test
    void theReorderLevelsOfAProductAreSetChangedAndRemoved() throws Exception {
        push(tenant, op("reorder_level.set", levels(product, 5_000L, 8_000L, 20_000L)));
        assertThat(admin.queryForMap("SELECT minimum_milli, reorder_point_milli, maximum_milli FROM product_reorder_level WHERE tenant_id = ?", tenant))
                .containsEntry("minimum_milli", 5_000L).containsEntry("reorder_point_milli", 8_000L).containsEntry("maximum_milli", 20_000L);

        push(tenant, op("reorder_level.set", levels(product, 2_000L, null, null)));
        assertThat(admin.queryForMap("SELECT minimum_milli, reorder_point_milli FROM product_reorder_level WHERE tenant_id = ?", tenant))
                .containsEntry("minimum_milli", 2_000L).containsEntry("reorder_point_milli", null);

        push(tenant, op("reorder_level.set", levels(product, null, null, null)));
        assertThat(count("product_reorder_level", tenant)).isZero();
        assertThat(count("audit_log", tenant)).isEqualTo(3);
    }

    @Test
    void levelsInTheWrongOrderAreKeptForReview() throws Exception {
        JsonNode response = push(tenant, op("reorder_level.set", levels(product, 5_000L, 8_000L, 8_000L)));

        assertThat(statuses(response)).containsExactly("quarantined");
        assertThat(count("product_reorder_level", tenant)).isZero();
    }

    @Test
    void businessesNeverSeeEachOthersSuppliersAndTheSameIdsDoNotCollide() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, 3)));
        assertThat(statuses(push(otherTenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)))))
                .containsExactly("accepted");

        assertThat(seenByApplication(tenant, "supplier")).isOne();
        assertThat(seenByApplication(otherTenant, "supplier")).isOne();
        Integer otherTerms = TenantContext.callAs(otherTenant, () -> transaction.execute(
                status -> app.queryForObject("SELECT payment_terms_days FROM supplier", Integer.class)));
        assertThat(otherTerms).isZero();
        assertThat(pull(otherTenant).get("changes")).hasSize(1);
    }

    // helpers -------------------------------------------------------------------------------------------------

    @Test
    void aPartialReceiptIsStoredOnceAndEntersTheStockOfTheCoreWithItsCost() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, null)));
        UUID orderId = Uuid7.next();
        push(tenant, op("purchase_order.sent", order(orderId, 7, 50_000_000L, 10_000)));
        ObjectNode receipt = receipt(Uuid7.next(), orderId, 1, 6_000, 52_500_000L);

        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", receipt)))).containsExactly("accepted");
        assertThat(admin.queryForMap("SELECT folio, total_cents, document_folio FROM purchase_receipt WHERE tenant_id = ?", tenant))
                .containsEntry("folio", 1).containsEntry("total_cents", 31_500L).containsEntry("document_folio", "FAC-1234");
        assertThat(admin.queryForMap("SELECT source, quantity_milli, unit_cost_e6 FROM stock_receipt WHERE tenant_id = ?", tenant))
                .containsEntry("source", "purchase").containsEntry("quantity_milli", 6_000L).containsEntry("unit_cost_e6", 52_500_000L);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'purchase_receipt.record'", Integer.class, tenant))
                .isOne();
        // The same receipt under another operation is not stored twice, and the stock does not enter twice.
        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", receipt)))).containsExactly("quarantined");
        assertThat(count("stock_receipt", tenant)).isOne();
        try {
            admin.update("UPDATE purchase_receipt_line SET quantity_milli = 1");
            throw new AssertionError("The receipt accepted an edit");
        } catch (org.springframework.dao.DataAccessException expected) {
            assertThat(expected.getMostSpecificCause().getMessage()).contains("append-only");
        }
    }

    @Test
    void aReceiptOfAnUnknownOrderOrOfALineTheOrderLacksIsKeptForReview() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        UUID orderId = Uuid7.next();

        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", receipt(Uuid7.next(), orderId, 1, 1_000, 1L))))).containsExactly("quarantined");
        push(tenant, op("purchase_order.sent", order(orderId, 7, 50_000_000L, 10_000)));
        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", receipt(Uuid7.next(), orderId, 2, 1_000, 1L))))).containsExactly("quarantined");
        ObjectNode wrongTotal = receipt(Uuid7.next(), orderId, 1, 1_000, 50_000_000L);
        wrongTotal.put("totalCents", 1);
        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", wrongTotal)))).containsExactly("quarantined");
        assertThat(count("purchase_receipt", tenant)).isZero();
        assertThat(count("stock_receipt", tenant)).isZero();
    }

    @Test
    void businessesNeverSeeEachOthersReceipts() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 0, null)));
        UUID orderId = Uuid7.next();
        push(tenant, op("purchase_order.sent", order(orderId, 7, 50_000_000L, 10_000)));
        push(tenant, op("purchase_receipt.recorded", receipt(Uuid7.next(), orderId, 1, 10_000, 50_000_000L)));

        assertThat(seenByApplication(tenant, "purchase_receipt")).isOne();
        assertThat(seenByApplication(tenant, "purchase_receipt_line")).isOne();
        assertThat(seenByApplication(otherTenant, "purchase_receipt")).isZero();
        assertThat(seenByApplication(otherTenant, "purchase_receipt_line")).isZero();
    }

    @Test
    void aReceiptOpensWhatItOwesAndPaymentsLowerItButNeverBelowZero() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, null)));
        UUID orderId = Uuid7.next();
        push(tenant, op("purchase_order.sent", order(orderId, 7, 50_000_000L, 10_000)));
        UUID receiptId = Uuid7.next();
        ObjectNode receipt = receipt(receiptId, orderId, 1, 10_000, 50_000_000L);

        // The receipt and what it leaves owed travel in one batch, in that order.
        assertThat(statuses(push(tenant, op("purchase_receipt.recorded", receipt), op("supplier_payable.opened", payable(receiptId, 58_000)))))
                .containsExactly("accepted", "accepted");
        assertThat(admin.queryForMap("SELECT amount_cents, due_day::text FROM supplier_payable WHERE tenant_id = ?", tenant))
                .containsEntry("amount_cents", 58_000L).containsEntry("due_day", "2027-01-04");

        assertThat(statuses(push(tenant, op("supplier_payment.recorded", payment(receiptId, 50_000, true))))).containsExactly("accepted");
        // Above the 80.00 left, so it waits for review and nothing is stored.
        assertThat(statuses(push(tenant, op("supplier_payment.recorded", payment(receiptId, 8_001, false))))).containsExactly("quarantined");
        assertThat(statuses(push(tenant, op("supplier_payment.recorded", payment(receiptId, 8_000, false))))).containsExactly("accepted");
        assertThat(admin.queryForObject("SELECT sum(amount_cents) FROM supplier_payment WHERE tenant_id = ?", Long.class, tenant)).isEqualTo(58_000L);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'supplier_payment.record'", Integer.class, tenant))
                .isEqualTo(2);
        assertThat(statuses(push(tenant, op("supplier_payable.opened", payable(receiptId, 58_000))))).containsExactly("quarantined");
        try {
            admin.update("UPDATE supplier_payment SET amount_cents = 1");
            throw new AssertionError("A payment accepted an edit");
        } catch (org.springframework.dao.DataAccessException expected) {
            assertThat(expected.getMostSpecificCause().getMessage()).contains("append-only");
        }
    }

    @Test
    void aPayableOfAnUnknownReceiptOrAPaymentOfAnUnknownPayableIsKeptForReview() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, null)));
        UUID receiptId = Uuid7.next();

        assertThat(statuses(push(tenant, op("supplier_payable.opened", payable(receiptId, 1_000))))).containsExactly("quarantined");
        assertThat(statuses(push(tenant, op("supplier_payment.recorded", payment(receiptId, 1_000, false))))).containsExactly("quarantined");
        assertThat(count("supplier_payable", tenant)).isZero();
        assertThat(count("supplier_payment", tenant)).isZero();
    }

    @Test
    void businessesNeverSeeEachOthersPayablesOrPayments() throws Exception {
        push(tenant, op("supplier.upserted", supplier(supplier, "Ferretera del Centro", 1, 30, null)));
        UUID orderId = Uuid7.next();
        push(tenant, op("purchase_order.sent", order(orderId, 7, 50_000_000L, 10_000)));
        UUID receiptId = Uuid7.next();
        push(tenant, op("purchase_receipt.recorded", receipt(receiptId, orderId, 1, 10_000, 50_000_000L)),
                op("supplier_payable.opened", payable(receiptId, 58_000)), op("supplier_payment.recorded", payment(receiptId, 1_000, false)));

        assertThat(seenByApplication(tenant, "supplier_payable")).isOne();
        assertThat(seenByApplication(tenant, "supplier_payment")).isOne();
        assertThat(seenByApplication(otherTenant, "supplier_payable")).isZero();
        assertThat(seenByApplication(otherTenant, "supplier_payment")).isZero();
    }

    private ObjectNode payable(UUID receiptId, long amountCents) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("receiptId", receiptId.toString());
        payload.put("supplierId", supplier.toString());
        payload.put("amountCents", amountCents);
        payload.put("receivedDay", "2026-12-05");
        payload.put("dueDay", "2027-01-04");
        return payload;
    }

    private ObjectNode payment(UUID receiptId, long amountCents, boolean inCash) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("paymentId", Uuid7.next().toString());
        payload.put("receiptId", receiptId.toString());
        payload.put("supplierId", supplier.toString());
        payload.put("amountCents", amountCents);
        payload.put("method", inCash ? "cash" : "transfer");
        if (inCash) {
            payload.putNull("reference");
            payload.put("cashMovementId", Uuid7.next().toString());
        } else {
            payload.put("reference", "SPEI 123");
            payload.putNull("cashMovementId");
        }
        payload.put("paidBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        payload.put("paidAt", OCCURRED_AT);
        return payload;
    }

    private ObjectNode receipt(UUID receiptId, UUID orderId, int orderLineNumber, long quantityMilli, long unitCostE6) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("receiptId", receiptId.toString());
        payload.put("folio", 1);
        payload.put("orderId", orderId.toString());
        payload.put("supplierId", supplier.toString());
        payload.put("documentFolio", "FAC-1234");
        payload.putNull("documentSubtotalCents");
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("lineId", Uuid7.next().toString());
        line.put("orderLineNumber", orderLineNumber);
        line.put("productId", product.toString());
        line.put("description", "Cinta métrica 5 m");
        line.put("unit", "piece");
        line.put("quantityMilli", quantityMilli);
        line.put("unitCostE6", unitCostE6);
        long cents = (unitCostE6 * quantityMilli + 5_000_000L) / 10_000_000L;
        line.put("lineTotalCents", cents);
        payload.put("totalCents", cents);
        payload.put("receivedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        payload.put("receivedAt", OCCURRED_AT);
        return payload;
    }

    private ObjectNode supplier(UUID id, String name, long revision, Integer paymentTermsDays, Integer leadTimeDays) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("supplierId", id.toString());
        payload.put("name", name);
        payload.put("contact", "55 1234 5678");
        payload.putNull("notes");
        payload.put("isActive", true);
        payload.put("paymentTermsDays", paymentTermsDays);
        if (leadTimeDays == null) {
            payload.putNull("leadTimeDays");
        } else {
            payload.put("leadTimeDays", leadTimeDays);
        }
        payload.put("revision", revision);
        payload.put("savedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    private ObjectNode codes(UUID supplierId, UUID productId, String... codes) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("supplierId", supplierId.toString());
        payload.put("productId", productId.toString());
        ArrayNode list = payload.putArray("codes");
        for (String code : codes) {
            ObjectNode entry = list.addObject();
            entry.put("supplierCode", code);
            entry.put("listCostE6", 50_000_000L);
            entry.putNull("purchaseUnit");
        }
        payload.put("savedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    private ObjectNode order(UUID orderId, int folio, long unitCostE6, long quantityMilli) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("orderId", orderId.toString());
        payload.put("folio", folio);
        payload.put("supplierId", supplier.toString());
        payload.put("supplierName", "Ferretera del Centro");
        payload.putNull("notes");
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("lineNumber", 1);
        line.put("productId", product.toString());
        line.put("description", "Cinta métrica 5 m");
        line.put("supplierCode", "CM-5");
        line.putNull("barcode");
        line.put("unit", "piece");
        line.put("quantityMilli", quantityMilli);
        line.put("unitCostE6", unitCostE6);
        long cents = (unitCostE6 * quantityMilli + 5_000_000L) / 10_000_000L;
        line.put("lineTotalCents", cents);
        payload.put("totalCents", cents);
        payload.put("sentBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    private ObjectNode levels(UUID productId, Long minimum, Long reorderPoint, Long maximum) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("productId", productId.toString());
        payload.put("minimumMilli", minimum);
        payload.put("reorderPointMilli", reorderPoint);
        payload.put("maximumMilli", maximum);
        payload.put("savedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    private ObjectNode op(String type, ObjectNode payload) {
        ObjectNode operation = JSON.createObjectNode();
        operation.put("opId", Uuid7.next().toString());
        operation.put("deviceSeq", deviceSeq.incrementAndGet());
        operation.put("type", type);
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", OCCURRED_AT);
        operation.set("payload", payload);
        return operation;
    }

    private JsonNode push(UUID business, ObjectNode... operations) throws Exception {
        ObjectNode batch = JSON.createObjectNode();
        batch.put("registerId", registerOf(business).toString());
        ArrayNode array = batch.putArray("operations");
        for (ObjectNode operation : operations) {
            array.add(operation);
        }
        String body = mvc.perform(post("/sync/push").with(token(business)).contentType(MediaType.APPLICATION_JSON).content(batch.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body);
    }

    private JsonNode pull(UUID business) throws Exception {
        String body = mvc.perform(get("/sync/pull?cursor=0").with(token(business)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body);
    }

    private UUID registerOf(UUID business) {
        return business.equals(tenant) ? register : otherRegister;
    }

    /** The device credential of the register of the business, enrolled on first use (ADR 0054). */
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

    private int seenByApplication(UUID business, String table) {
        return TenantContext.callAs(business, () -> transaction.execute(
                status -> app.queryForObject("SELECT count(*) FROM " + table, Integer.class)));
    }
}
