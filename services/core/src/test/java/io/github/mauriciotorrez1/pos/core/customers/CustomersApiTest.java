package io.github.mauriciotorrez1.pos.core.customers;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.security.SecuredApiTest;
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
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Customers through the real API with real Supabase Auth tokens and a real PostgreSQL (F2-04, F2-05, ADR 0092): the privacy
 * notice, who sees and changes what, the revisions, the erasure, the isolation between businesses, the audit without
 * personal data, the feed for the registers, what the registers send, and the history.
 */
class CustomersApiTest extends SecuredApiTest {

    @Autowired
    private JsonMapper json;

    private UUID tenant;
    private Actor owner;
    private Actor manager;
    private Actor cashier;

    @BeforeAll
    void seed() {
        tenant = seedTenant();
        owner = seedActor(tenant, Role.OWNER, true);
        manager = seedActor(tenant, Role.MANAGER, true);
        cashier = seedActor(tenant, Role.CASHIER, true);
    }

    private record Answer(int status, JsonNode body) {
    }

    private Answer send(Actor actor, HttpMethod method, String path, Object body, UUID idempotencyKey) {
        var request = client.method(method).uri(path).header("Authorization", actor.bearer());
        if (idempotencyKey != null) {
            request = request.header("Idempotency-Key", idempotencyKey.toString());
        }
        var result = (body == null ? request.exchange()
                : request.contentType(MediaType.APPLICATION_JSON).body(json.writeValueAsString(body)).exchange())
                .expectBody(String.class).returnResult();
        String text = result.getResponseBody();
        return new Answer(result.getStatus().value(), text == null || text.isBlank() ? null : json.readTree(text));
    }

    private Answer create(Actor actor, Map<String, Object> body) {
        return send(actor, HttpMethod.POST, "/customers", body, Uuid7.next());
    }

    private static Map<String, Object> customer(String name, String phone) {
        Map<String, Object> body = new HashMap<>();
        body.put("name", name);
        body.put("phone", phone);
        body.put("privacyAccepted", true);
        return body;
    }

    private static Map<String, Object> fiscal() {
        return Map.of("rfc", "pejj800101ab1", "legalName", "JUAN PEREZ JIMENEZ", "taxRegime", "612", "postalCode", "06600",
                "cfdiUse", "G03");
    }

    private UUID createdId(Answer answer) {
        assertThat(answer.status()).as(String.valueOf(answer.body())).isEqualTo(201);
        return UUID.fromString(answer.body().get("id").asString());
    }

    @Test
    void aManagerCreatesACustomerWithTheAcceptedNoticeAndTheDataIsCleaned() {
        Map<String, Object> body = customer("  Juan Pérez ", "55 1234-5678");
        body.put("fiscal", fiscal());
        body.put("email", "juan@example.com");

        Answer answer = create(manager, body);

        assertThat(answer.status()).isEqualTo(201);
        assertThat(answer.body().get("name").asString()).isEqualTo("Juan Pérez");
        assertThat(answer.body().get("phone").asString()).isEqualTo("5512345678");
        assertThat(answer.body().get("fiscal").get("rfc").asString()).isEqualTo("PEJJ800101AB1");
        assertThat(answer.body().get("privacyNoticeVersion").asInt()).isEqualTo(CustomerDirectory.PRIVACY_NOTICE_VERSION);
        assertThat(answer.body().get("revision").asLong()).isOne();
    }

    @Test
    void withoutTheAcceptedNoticeNothingIsKept() {
        Map<String, Object> body = customer("Sin aviso " + Uuid7.next(), "5511111111");
        body.put("privacyAccepted", false);

        Answer answer = create(manager, body);

        assertThat(answer.status()).isEqualTo(400);
        assertThat(answer.body().get("errors").get(0).get("field").asString()).isEqualTo("privacyAccepted");
        assertThat(admin.queryForObject("SELECT count(*) FROM customer WHERE name = ?", Integer.class, body.get("name"))).isZero();
    }

    @Test
    void theSameIdempotencyKeyCreatesOneCustomer() {
        UUID key = Uuid7.next();
        Map<String, Object> body = customer("Una vez " + Uuid7.next(), "5522222222");

        Answer first = send(manager, HttpMethod.POST, "/customers", body, key);
        Answer again = send(manager, HttpMethod.POST, "/customers", body, key);

        assertThat(first.status()).isEqualTo(201);
        assertThat(again.status()).isEqualTo(200);
        assertThat(again.body().get("id")).isEqualTo(first.body().get("id"));
        assertThat(admin.queryForObject("SELECT count(*) FROM customer WHERE name = ?", Integer.class, body.get("name"))).isOne();
    }

    @Test
    void badFiscalDataIsRefusedFieldByField() {
        Map<String, Object> body = customer("RFC malo", "5533333333");
        body.put("fiscal", Map.of("rfc", "XAXX010101000", "legalName", "X", "taxRegime", "612", "postalCode", "6600",
                "cfdiUse", "G03"));

        Answer answer = create(manager, body);

        assertThat(answer.status()).isEqualTo(400);
        List<String> fields = new ArrayList<>();
        answer.body().get("errors").forEach(error -> fields.add(error.get("field").asString()));
        assertThat(fields).contains("fiscal.rfc", "fiscal.postalCode");
        assertThat(answer.body().toString()).doesNotContain("XAXX010101000");
    }

    @Test
    void aCashierSearchesButNeverReadsTheFiscalDataNorChangesACustomer() {
        String name = "Cajero ve " + Uuid7.next();
        Map<String, Object> body = customer(name, "5544444444");
        body.put("fiscal", fiscal());
        UUID id = createdId(create(owner, body));

        Answer found = send(cashier, HttpMethod.GET, "/customers?q=" + name.substring(0, 12).toLowerCase(), null, null);

        assertThat(found.status()).isEqualTo(200);
        assertThat(found.body().get("items").toString()).contains(id.toString()).doesNotContain("PEJJ800101AB1");
        assertThat(found.body().get("items").get(0).get("hasFiscal").asBoolean()).isTrue();
        assertThat(send(cashier, HttpMethod.GET, "/customers/" + id, null, null).status()).isEqualTo(403);
        assertThat(send(cashier, HttpMethod.GET, "/customers/" + id + "/history", null, null).status()).isEqualTo(403);
        assertThat(create(cashier, customer("No puede", "5555555555")).status()).isEqualTo(403);
        assertThat(send(cashier, HttpMethod.PATCH, "/customers/" + id, Map.of("expectedRevision", 1, "name", "X"), null).status())
                .isEqualTo(403);
    }

    @Test
    void theSearchFindsByPhoneDigitsHoweverTheyAreTyped() {
        String phone = "55" + String.valueOf(System.nanoTime()).substring(0, 8);
        Map<String, Object> body = customer("Por teléfono " + Uuid7.next(), phone);
        UUID id = createdId(create(owner, body));

        Answer byPhone = send(owner, HttpMethod.GET, "/customers?q=" + phone.substring(0, 6) + "-" + phone.substring(6), null, null);

        assertThat(byPhone.body().get("items").toString()).contains(id.toString());
    }

    @Test
    void aChangeNeedsTheRevisionItReadAndIsAuditedWithoutValues() {
        Map<String, Object> body = customer("Revisión " + Uuid7.next(), "5566666666");
        UUID id = createdId(create(owner, body));
        Map<String, Object> change = new HashMap<>(body);
        change.put("phone", "5577777777");
        change.put("email", "secreto@example.com");
        change.put("expectedRevision", 1);

        Answer first = send(manager, HttpMethod.PATCH, "/customers/" + id, change, null);
        Answer stale = send(owner, HttpMethod.PATCH, "/customers/" + id, change, null);

        assertThat(first.status()).isEqualTo(200);
        assertThat(first.body().get("revision").asLong()).isEqualTo(2);
        assertThat(stale.status()).isEqualTo(409);
        assertThat(stale.body().get("currentRevision").asLong()).isEqualTo(2);
        List<String> audit = admin.queryForList(
                "SELECT action || ' ' || coalesce(old_value::text, '') || ' ' || new_value::text FROM audit_log WHERE entity_id = ? ORDER BY created_at",
                String.class, id);
        assertThat(audit).hasSize(2);
        assertThat(audit.get(1)).startsWith("customer.updated").contains("phone", "email")
                .doesNotContain("5577777777", "secreto@example.com", "5566666666");
    }

    @Test
    void onlyTheOwnerErasesAndAnErasedCustomerKeepsNothingAndNeverChangesAgain() {
        Map<String, Object> body = customer("Borrar " + Uuid7.next(), "5588888888");
        body.put("fiscal", fiscal());
        UUID id = createdId(create(owner, body));

        assertThat(send(manager, HttpMethod.POST, "/customers/" + id + "/erase", Map.of("expectedRevision", 1), null).status())
                .isEqualTo(403);
        Answer erased = send(owner, HttpMethod.POST, "/customers/" + id + "/erase", Map.of("expectedRevision", 1), null);

        assertThat(erased.status()).isEqualTo(200);
        assertThat(erased.body().get("erased").asBoolean()).isTrue();
        Map<String, Object> row = admin.queryForMap("SELECT * FROM customer WHERE id = ?", id);
        assertThat(row).containsEntry("name", "Cliente eliminado").containsEntry("phone", null).containsEntry("rfc", null)
                .containsEntry("is_active", false);
        Map<String, Object> change = new HashMap<>(body);
        change.put("expectedRevision", 2);
        assertThat(send(owner, HttpMethod.PATCH, "/customers/" + id, change, null).status()).isEqualTo(410);
        assertThat(send(owner, HttpMethod.GET, "/customers?q=Borrar", null, null).body().get("items").toString())
                .doesNotContain(id.toString());
    }

    @Test
    void anotherBusinessNeverSeesTheCustomers() {
        String name = "Aislado " + Uuid7.next();
        UUID id = createdId(create(owner, customer(name, "5599999999")));
        Actor stranger = seedActor(seedTenant(), Role.OWNER, true);

        assertThat(send(stranger, HttpMethod.GET, "/customers/" + id, null, null).status()).isEqualTo(404);
        assertThat(send(stranger, HttpMethod.GET, "/customers?q=Aislado", null, null).body().get("total").asLong()).isZero();
        assertThat(send(stranger, HttpMethod.PATCH, "/customers/" + id,
                Map.of("expectedRevision", 1, "name", "Robado", "privacyAccepted", true), null).status()).isEqualTo(404);
    }

    @Test
    void everyChangeIsAnnouncedToTheRegisters() {
        UUID business = seedTenant();
        Actor boss = seedActor(business, Role.OWNER, true);
        UUID id = createdId(create(boss, customer("Feed " + Uuid7.next(), "5512121212")));
        send(boss, HttpMethod.POST, "/customers/" + id + "/erase", Map.of("expectedRevision", 1), null);

        List<Map<String, Object>> changes = admin.queryForList(
                "SELECT entity_type, entity_id, deleted, payload::text AS payload FROM sync_change WHERE tenant_id = ? ORDER BY seq", business);

        assertThat(changes).hasSize(2);
        assertThat(changes).allSatisfy(change -> assertThat(change).containsEntry("entity_type", "customer").containsEntry("entity_id", id)
                .containsEntry("deleted", false));
        assertThat(changes.get(1).get("payload").toString()).contains("\"erased\": true", "\"revision\": 2").doesNotContain("5512121212");
    }

    // what the registers send -----------------------------------------------------------------------------------

    @Test
    void aCustomerCreatedAtARegisterIsStoredAndTheHigherRevisionWins() {
        UUID business = seedTenant();
        Actor boss = seedActor(business, Role.OWNER, true);
        UUID register = Uuid7.next();
        String device = DeviceFixtures.enroll(admin, business, register);
        UUID id = Uuid7.next();

        assertThat(push(device, register, upsert(id, "Desde la caja", "5513131313", 1, false))).containsExactly("accepted");
        assertThat(push(device, register, upsert(id, "Cambio en caja", "5514141414", 2, false))).containsExactly("accepted");
        // An older copy arrives late: the core keeps its own and announces it again.
        assertThat(push(device, register, upsert(id, "Copia vieja", "5515151515", 1, false))).containsExactly("accepted");

        Answer stored = send(boss, HttpMethod.GET, "/customers/" + id, null, null);
        assertThat(stored.body().get("name").asString()).isEqualTo("Cambio en caja");
        assertThat(stored.body().get("revision").asLong()).isEqualTo(2);
        assertThat(admin.queryForObject("SELECT count(*) FROM sync_change WHERE tenant_id = ? AND entity_id = ?", Integer.class, business, id))
                .isEqualTo(3);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND entity_id = ?", Integer.class, business, id))
                .isEqualTo(2);
    }

    @Test
    void anErasedCustomerStaysErasedWhateverARegisterSendsLater() {
        UUID business = seedTenant();
        UUID register = Uuid7.next();
        String device = DeviceFixtures.enroll(admin, business, register);
        UUID id = Uuid7.next();
        push(device, register, upsert(id, "Se va", "5516161616", 1, false));

        assertThat(push(device, register, upsert(id, "Cliente eliminado", null, 2, true))).containsExactly("accepted");
        assertThat(push(device, register, upsert(id, "Vuelve", "5517171717", 9, false))).containsExactly("accepted");

        Map<String, Object> row = admin.queryForMap("SELECT name, phone, erased_at, revision FROM customer WHERE tenant_id = ? AND id = ?",
                business, id);
        assertThat(row).containsEntry("name", "Cliente eliminado").containsEntry("phone", null).containsEntry("revision", 2L);
        assertThat(row.get("erased_at")).isNotNull();
    }

    @Test
    void aCustomerThatBreaksARuleOfTheCoreGoesToQuarantine() {
        UUID business = seedTenant();
        UUID register = Uuid7.next();
        String device = DeviceFixtures.enroll(admin, business, register);
        ObjectNode operation = upsert(Uuid7.next(), "RFC genérico", "5518181818", 1, false);
        ObjectNode fiscal = ((ObjectNode) operation.get("payload")).putObject("fiscal");
        fiscal.put("rfc", "XAXX010101000").put("legalName", "PUBLICO").put("taxRegime", "616").put("postalCode", "06600")
                .put("cfdiUse", "S01");

        assertThat(push(device, register, operation)).containsExactly("quarantined");
        assertThat(admin.queryForObject("SELECT count(*) FROM customer WHERE tenant_id = ?", Integer.class, business)).isZero();
    }

    @Test
    void theCustomerCasesOfTheContractAreAcceptedAndASaleKeepsItsCustomer() throws IOException {
        UUID business = seedTenant();
        Actor boss = seedActor(business, Role.OWNER, true);
        UUID register = Uuid7.next();
        String device = DeviceFixtures.enroll(admin, business, register);
        JsonNode cases = read("/contracts/cases/sync-push.json");
        UUID customerId = UUID.fromString("0193a5c0-0000-7000-8000-000000002001");
        int pushed = 0;
        int salesOfTheCustomer = 0;
        for (JsonNode example : cases.get("requests")) {
            String name = example.get("name").asString();
            if (!name.contains("customer")) {
                continue;
            }
            ObjectNode copy = (ObjectNode) example.get("request").deepCopy();
            copy.put("registerId", register.toString());
            List<String> statuses = pushBatch(device, copy);
            assertThat(statuses).as(name).containsOnly("accepted");
            pushed++;
            salesOfTheCustomer += countSalesOf(copy, customerId);
        }

        assertThat(pushed).as("customer cases in the contract").isGreaterThanOrEqualTo(4);
        assertThat(salesOfTheCustomer).as("sales of the customer in the contract").isPositive();
        assertThat(admin.queryForObject("SELECT count(*) FROM sale WHERE tenant_id = ? AND customer_id = ?", Integer.class, business,
                customerId)).isEqualTo(salesOfTheCustomer);
        Answer history = send(boss, HttpMethod.GET, "/customers/" + customerId + "/history", null, null);
        assertThat(history.status()).isEqualTo(200);
        assertThat(history.body().get("items").get(0).get("kind").asString()).isEqualTo("SALE");
    }

    /**
     * Counts the completed sales of a batch that name the customer, so the test follows the cases of the contract.
     *
     * @param batch the push request
     * @param customerId the customer to look for
     * @return how many sales of the batch carry that customer
     */
    private static int countSalesOf(JsonNode batch, UUID customerId) {
        int count = 0;
        for (JsonNode operation : batch.get("operations")) {
            JsonNode customer = operation.get("payload").get("customerId");
            if ("sale.completed".equals(operation.get("type").asString()) && customer != null && customerId.toString().equals(customer.asString())) {
                count++;
            }
        }
        return count;
    }

    // history ---------------------------------------------------------------------------------------------------

    @Test
    void theHistoryListsPurchasesReturnsAndInvoicesNewestFirstWithTheTotals() {
        UUID business = seedTenant();
        Actor boss = seedActor(business, Role.OWNER, true);
        UUID id = createdId(create(boss, customer("Historial " + Uuid7.next(), "5519191919")));
        UUID older = seedSale(business, id, 1, Instant.parse("2026-12-01T16:00:00Z"), 11_600);
        UUID newer = seedSale(business, id, 2, Instant.parse("2026-12-02T16:00:00Z"), 23_200);
        seedSale(business, null, 3, Instant.parse("2026-12-03T16:00:00Z"), 5_000);
        UUID refund = seedReturn(business, older, Instant.parse("2026-12-04T16:00:00Z"), 1_160);

        Answer history = send(boss, HttpMethod.GET, "/customers/" + id + "/history?size=10", null, null);

        assertThat(history.status()).isEqualTo(200);
        assertThat(history.body().get("total").asLong()).isEqualTo(3);
        assertThat(history.body().get("purchasedCents").asLong()).isEqualTo(34_800);
        assertThat(history.body().get("returnedCents").asLong()).isEqualTo(1_160);
        List<String> ids = new ArrayList<>();
        history.body().get("items").forEach(entry -> ids.add(entry.get("id").asString()));
        assertThat(ids).containsExactly(refund.toString(), newer.toString(), older.toString());
    }

    @Test
    void theHistoryOfACustomerWithThousandsOfPurchasesAnswersInLessThan300Milliseconds() {
        UUID business = seedTenant();
        Actor boss = seedActor(business, Role.OWNER, true);
        UUID id = createdId(create(boss, customer("Frecuente " + Uuid7.next(), "5520202020")));
        List<Object[]> rows = new ArrayList<>();
        Instant start = Instant.parse("2025-01-01T16:00:00Z");
        for (int i = 1; i <= 5_000; i++) {
            rows.add(new Object[] {business, Uuid7.next(), Uuid7.next(), Uuid7.next(), i, Timestamp.from(start.plusSeconds(i * 600L)),
                1_000, 160, 1_160, i % 5 == 0 ? null : id});
        }
        admin.batchUpdate("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, subtotal_cents, tax_cents, total_cents, customer_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, rows);
        admin.execute("ANALYZE sale");
        send(boss, HttpMethod.GET, "/customers/" + id + "/history", null, null);

        long began = System.nanoTime();
        Answer history = send(boss, HttpMethod.GET, "/customers/" + id + "/history?page=3&size=50", null, null);
        long millis = (System.nanoTime() - began) / 1_000_000;

        assertThat(history.body().get("total").asLong()).isEqualTo(4_000);
        assertThat(millis).as("history answer time in ms").isLessThan(300);
    }

    // helpers ---------------------------------------------------------------------------------------------------

    private UUID seedSale(UUID business, UUID customerId, long folio, Instant at, long total) {
        UUID id = Uuid7.next();
        long tax = total * 16 / 116;
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, subtotal_cents, tax_cents, total_cents, customer_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, business, id, Uuid7.next(), Uuid7.next(), folio, Timestamp.from(at), total - tax, tax, total, customerId);
        return id;
    }

    private UUID seedReturn(UUID business, UUID saleId, Instant at, long total) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO sale_return (tenant_id, id, op_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents, received_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'No le quedó', ?, ?)
                """, business, id, Uuid7.next(), saleId, Uuid7.next(), Uuid7.next(), Uuid7.next(), total, Timestamp.from(at));
        return id;
    }

    private ObjectNode upsert(UUID customerId, String name, String phone, long revision, boolean erased) {
        UUID person = Uuid7.next();
        ObjectNode payload = json.createObjectNode();
        payload.put("customerId", customerId.toString());
        payload.put("name", name);
        if (phone == null) {
            payload.putNull("phone");
        } else {
            payload.put("phone", phone);
        }
        payload.putNull("email");
        payload.putNull("fiscal");
        payload.putNull("notes");
        payload.put("isActive", !erased);
        payload.put("erased", erased);
        ObjectNode privacy = payload.putObject("privacy");
        privacy.put("noticeVersion", 1);
        privacy.put("acceptedAt", "2026-12-15T10:00:00.000Z");
        privacy.put("recordedBy", person.toString());
        payload.put("revision", revision);
        payload.put("savedBy", person.toString());
        payload.putNull("authorizedBy");
        ObjectNode operation = json.createObjectNode();
        operation.put("opId", Uuid7.next().toString());
        operation.put("deviceSeq", revision);
        operation.put("type", "customer.upserted");
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", "2026-12-15T10:00:00.000Z");
        operation.set("payload", payload);
        return operation;
    }

    private List<String> push(String device, UUID register, ObjectNode operation) {
        ObjectNode batch = json.createObjectNode();
        batch.put("registerId", register.toString());
        batch.putArray("operations").add(operation);
        return pushBatch(device, batch);
    }

    private List<String> pushBatch(String device, ObjectNode batch) {
        String body = client.post().uri("/sync/push").header("Authorization", "Device " + device)
                .contentType(MediaType.APPLICATION_JSON).body(batch.toString()).exchange()
                .expectStatus().isOk().expectBody(String.class).returnResult().getResponseBody();
        List<String> statuses = new ArrayList<>();
        json.readTree(body).get("results").forEach(result -> statuses.add(result.get("status").asString()));
        return statuses;
    }

    private static JsonNode read(String resource) throws IOException {
        try (InputStream cases = CustomersApiTest.class.getResourceAsStream(resource)) {
            return JsonMapper.builder().build().readTree(Objects.requireNonNull(cases, resource));
        }
    }
}
