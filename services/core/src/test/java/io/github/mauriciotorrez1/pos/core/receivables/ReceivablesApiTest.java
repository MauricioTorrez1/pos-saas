package io.github.mauriciotorrez1.pos.core.receivables;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.security.SecuredApiTest;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The accounts of customers through the real API, real Supabase Auth tokens and a real PostgreSQL (F2-08, F2-09, F2-10,
 * ADR 0097): the credit limit only the owner sets, the charges that sales on credit write, the payments and refunds,
 * the audit of a balance above the limit, the aging buckets, the statement, the isolation between businesses and the
 * append-only ledger.
 */
class ReceivablesApiTest extends SecuredApiTest {

    /** One sale of 116.00 pesos, split between cash and credit as each test needs. */
    private static final long SALE_TOTAL_CENTS = 11_600;

    @Autowired
    private JsonMapper json;

    private record Answer(int status, JsonNode body) {
    }

    /** A business with its owner, manager, cashier and an enrolled register. */
    private record Store(UUID tenant, Actor owner, Actor manager, Actor cashier, UUID register, String device) {
    }

    private Store store() {
        UUID tenant = seedTenant();
        UUID register = Uuid7.next();
        return new Store(tenant, seedActor(tenant, Role.OWNER, true), seedActor(tenant, Role.MANAGER, true),
                seedActor(tenant, Role.CASHIER, true), register, DeviceFixtures.enroll(admin, tenant, register));
    }

    private Answer send(Actor actor, HttpMethod method, String path, Object body) {
        var request = client.method(method).uri(path).header("Authorization", actor.bearer());
        if (method == HttpMethod.POST) {
            request = request.header("Idempotency-Key", Uuid7.next().toString());
        }
        var result = (body == null ? request.exchange()
                : request.contentType(MediaType.APPLICATION_JSON).body(json.writeValueAsString(body)).exchange())
                .expectBody(String.class).returnResult();
        String text = result.getResponseBody();
        return new Answer(result.getStatus().value(), text == null || text.isBlank() ? null : json.readTree(text));
    }

    private UUID customer(Store store, String name) {
        Answer created = send(store.owner(), HttpMethod.POST, "/customers",
                Map.of("name", name, "phone", "5512345678", "privacyAccepted", true));
        assertThat(created.status()).as(String.valueOf(created.body())).isEqualTo(201);
        return UUID.fromString(created.body().get("id").asString());
    }

    private Answer setLimit(Actor actor, UUID customerId, long cents) {
        long revision = send(actor, HttpMethod.GET, "/customers/" + customerId, null).body().get("revision").asLong();
        return send(actor, HttpMethod.PUT, "/customers/" + customerId + "/credit-limit",
                Map.of("creditLimitCents", cents, "expectedRevision", revision));
    }

    // the credit limit ------------------------------------------------------------------------------------------

    @Test
    void onlyTheOwnerSetsTheLimitAndItIsAuditedAndSentToTheRegisters() {
        Store store = store();
        UUID id = customer(store, "Maestro Ramírez");

        assertThat(setLimit(store.manager(), id, 50_000).status()).isEqualTo(403);
        Answer set = setLimit(store.owner(), id, 50_000);

        assertThat(set.status()).as(String.valueOf(set.body())).isEqualTo(200);
        assertThat(set.body().get("creditLimitCents").asLong()).isEqualTo(50_000);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'customer.credit_limit_changed'",
                Integer.class, store.tenant())).isOne();
        String feed = admin.queryForObject("SELECT payload::text FROM sync_change WHERE tenant_id = ? AND entity_id = ? ORDER BY seq DESC LIMIT 1",
                String.class, store.tenant(), id);
        assertThat(feed).contains("\"creditLimitCents\": 50000");
    }

    @Test
    void aStaleRevisionOrANegativeLimitIsRefused() {
        Store store = store();
        UUID id = customer(store, "Límite raro");

        assertThat(send(store.owner(), HttpMethod.PUT, "/customers/" + id + "/credit-limit",
                Map.of("creditLimitCents", 1_000, "expectedRevision", 99)).status()).isEqualTo(409);
        assertThat(send(store.owner(), HttpMethod.PUT, "/customers/" + id + "/credit-limit",
                Map.of("creditLimitCents", -1, "expectedRevision", 1)).status()).isEqualTo(400);
    }

    // the ledger ------------------------------------------------------------------------------------------------

    @Test
    void aSaleOnCreditChargesTheAccountAndAPaymentAndARefundLowerIt() {
        Store store = store();
        UUID id = customer(store, "Vecina Lupita");
        setLimit(store.owner(), id, 100_000);
        UUID sale = Uuid7.next();
        UUID creditPart = Uuid7.next();

        ObjectNode sold = saleOn(id, sale, 1, "2026-12-01T17:00:00Z", 1_600, creditPart);

        assertThat(push(store, sold)).containsExactly("accepted");
        assertThat(push(store, accountPayment(id, "transfer", 4_000, "SPEI-1", "2026-12-02T17:00:00Z"))).containsExactly("accepted");
        assertThat(push(store, refundToAccount(sold, 2_900, "2026-12-03T17:00:00Z"))).containsExactly("accepted");

        assertThat(balance(id)).isEqualTo(10_000 - 4_000 - 2_900);
        List<String> kinds = admin.queryForList("SELECT kind FROM account_entry WHERE tenant_id = ? ORDER BY occurred_at",
                String.class, store.tenant());
        assertThat(kinds).containsExactly("charge", "payment", "refund");
        assertThat(admin.queryForObject("SELECT id FROM account_entry WHERE tenant_id = ? AND kind = 'charge'", UUID.class,
                store.tenant())).isEqualTo(creditPart);
        assertThat(admin.queryForObject("SELECT count(*) FROM sync_change WHERE tenant_id = ? AND entity_type = 'account_entry'",
                Integer.class, store.tenant())).isEqualTo(3);
    }

    @Test
    void theSameOperationSentTwiceChargesOnce() {
        Store store = store();
        UUID id = customer(store, "Dos veces");
        ObjectNode sale = saleOn(id, Uuid7.next(), 1, "2026-12-01T17:00:00Z", 1_600, Uuid7.next());

        push(store, sale);
        assertThat(push(store, sale)).containsExactly("duplicate");

        assertThat(balance(id)).isEqualTo(10_000);
    }

    @Test
    void aChargeExactlyAtTheLimitIsQuietButOneAboveIsAuditedAndNeverRefused() {
        Store store = store();
        UUID id = customer(store, "Al tope");
        setLimit(store.owner(), id, 10_000);

        push(store, saleOn(id, Uuid7.next(), 1, "2026-12-01T17:00:00Z", 1_600, Uuid7.next()));
        assertThat(overLimitAudits(store)).isZero();

        assertThat(push(store, saleOn(id, Uuid7.next(), 2, "2026-12-01T18:00:00Z", 11_599, Uuid7.next()))).containsExactly("accepted");

        assertThat(balance(id)).isEqualTo(10_001);
        assertThat(overLimitAudits(store)).isOne();
        Answer aging = send(store.owner(), HttpMethod.GET, "/receivables/aging?asOf=2026-12-05", null);
        assertThat(aging.body().get("rows").get(0).get("overLimit").asBoolean()).isTrue();
    }

    @Test
    void twoRegistersChargingAtOnceBothLandAndTheExcessIsAudited() throws Exception {
        Store store = store();
        UUID id = customer(store, "Dos cajas");
        setLimit(store.owner(), id, 15_000);
        UUID second = Uuid7.next();
        String secondDevice = DeviceFixtures.enroll(admin, store.tenant(), second);
        ObjectNode first = saleOn(id, Uuid7.next(), 1, "2026-12-01T17:00:00Z", 1_600, Uuid7.next());
        ObjectNode other = saleOn(id, Uuid7.next(), 1, "2026-12-01T17:00:01Z", 1_600, Uuid7.next());

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Callable<List<String>>> both = List.of(
                    () -> pushBatch(store.device(), batch(store.register(), first)),
                    () -> pushBatch(secondDevice, batch(second, other)));
            for (Future<List<String>> result : pool.invokeAll(both)) {
                assertThat(result.get()).containsExactly("accepted");
            }
        } finally {
            pool.shutdown();
        }

        assertThat(balance(id)).isEqualTo(20_000);
        assertThat(overLimitAudits(store)).isBetween(1, 2);
    }

    @Test
    void aSaleOnCreditWithoutItsCustomerOrAPaymentForAStrangerGoesToQuarantine() {
        Store store = store();
        ObjectNode sale = saleOn(null, Uuid7.next(), 1, "2026-12-01T17:00:00Z", 1_600, Uuid7.next());
        ((ObjectNode) sale.get("payload")).remove("customerId");

        assertThat(pushRaw(store, sale)).containsExactly("quarantined");
        assertThat(push(store, accountPayment(Uuid7.next(), "cash", 100, null, "2026-12-02T17:00:00Z"))).containsExactly("quarantined");
        assertThat(admin.queryForObject("SELECT count(*) FROM account_entry WHERE tenant_id = ?", Integer.class, store.tenant())).isZero();
    }

    @Test
    void theLedgerCannotBeEditedByTheApplication() {
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'account_entry', 'UPDATE')", Boolean.class)).isFalse();
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'account_entry', 'DELETE')", Boolean.class)).isFalse();
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'account_entry', 'INSERT')", Boolean.class)).isTrue();
    }

    // reports ---------------------------------------------------------------------------------------------------

    @Test
    void theAgingAppliesPaymentsToTheOldestChargesAndSortsWhatIsLeftByAge() {
        Store store = store();
        UUID id = customer(store, "Antigüedad");
        // Charges of 100.00 at 120, 75, 45 and 10 days before 2026-12-10, then a payment of 150.00.
        push(store, saleOn(id, Uuid7.next(), 1, "2026-08-12T17:00:00Z", 1_600, Uuid7.next()));
        push(store, saleOn(id, Uuid7.next(), 2, "2026-09-26T17:00:00Z", 1_600, Uuid7.next()));
        push(store, saleOn(id, Uuid7.next(), 3, "2026-10-26T17:00:00Z", 1_600, Uuid7.next()));
        push(store, saleOn(id, Uuid7.next(), 4, "2026-11-30T17:00:00Z", 1_600, Uuid7.next()));
        push(store, accountPayment(id, "cash", 15_000, null, "2026-12-05T17:00:00Z"));

        Answer aging = send(store.manager(), HttpMethod.GET, "/receivables/aging?asOf=2026-12-10", null);

        assertThat(aging.status()).isEqualTo(200);
        JsonNode buckets = aging.body().get("rows").get(0).get("buckets");
        assertThat(buckets.get("over90Cents").asLong()).isZero();
        assertThat(buckets.get("upTo90Cents").asLong()).isEqualTo(5_000);
        assertThat(buckets.get("upTo60Cents").asLong()).isEqualTo(10_000);
        assertThat(buckets.get("upTo30Cents").asLong()).isEqualTo(10_000);
        assertThat(aging.body().get("totals").get("upTo30Cents").asLong()).isEqualTo(10_000);
        assertThat(send(store.cashier(), HttpMethod.GET, "/receivables/aging", null).status()).isEqualTo(403);
    }

    @Test
    void theStatementShowsTheOpeningBalanceTheMovementsWithARunningBalanceAndTheClosing() {
        Store store = store();
        UUID id = customer(store, "Estado de cuenta");
        push(store, saleOn(id, Uuid7.next(), 41, "2026-10-01T17:00:00Z", 1_600, Uuid7.next()));
        push(store, saleOn(id, Uuid7.next(), 42, "2026-11-10T17:00:00Z", 6_600, Uuid7.next()));
        push(store, accountPayment(id, "card_manual", 3_000, "AUT-123", "2026-11-20T17:00:00Z"));

        Answer statement = send(store.owner(), HttpMethod.GET, "/customers/" + id + "/statement?from=2026-11-01&to=2026-11-30", null);

        assertThat(statement.status()).as(String.valueOf(statement.body())).isEqualTo(200);
        assertThat(statement.body().get("openingBalanceCents").asLong()).isEqualTo(10_000);
        JsonNode lines = statement.body().get("lines");
        assertThat(lines).hasSize(2);
        assertThat(lines.get(0).get("kind").asString()).isEqualTo("charge");
        assertThat(lines.get(0).get("saleFolio").asLong()).isEqualTo(42);
        assertThat(lines.get(0).get("balanceCents").asLong()).isEqualTo(15_000);
        assertThat(lines.get(1).get("method").asString()).isEqualTo("card_manual");
        assertThat(lines.get(1).get("reference").asString()).isEqualTo("AUT-123");
        assertThat(lines.get(1).get("balanceCents").asLong()).isEqualTo(12_000);
        assertThat(statement.body().get("closingBalanceCents").asLong()).isEqualTo(12_000);
        assertThat(send(store.owner(), HttpMethod.GET, "/customers/" + id + "/statement?from=2026-11-30&to=2026-11-01", null).status())
                .isEqualTo(400);
    }

    @Test
    void anotherBusinessNeverSeesTheAccounts() {
        Store store = store();
        UUID id = customer(store, "Aislada");
        push(store, saleOn(id, Uuid7.next(), 1, "2026-12-01T17:00:00Z", 1_600, Uuid7.next()));
        Actor stranger = seedActor(seedTenant(), Role.OWNER, true);

        assertThat(send(stranger, HttpMethod.GET, "/customers/" + id + "/statement", null).status()).isEqualTo(404);
        assertThat(send(stranger, HttpMethod.GET, "/receivables/aging", null).body().get("rows")).isEmpty();
        // The stranger cannot even read the revision, so the change names the first one; it must still not land.
        assertThat(send(stranger, HttpMethod.PUT, "/customers/" + id + "/credit-limit", Map.of("creditLimitCents", 1, "expectedRevision", 1))
                .status()).isNotEqualTo(200);
    }

    @Test
    void theContractCasesOfCreditPaymentsAndLayawaysAreAccepted() throws IOException {
        Store store = store();
        JsonNode cases = read("/contracts/cases/sync-push.json");
        int pushed = 0;
        for (JsonNode example : cases.get("requests")) {
            String name = example.get("name").asString();
            if (!name.contains("customer") && !name.contains("F2-08") && !name.contains("F2-10")) {
                continue;
            }
            ObjectNode copy = (ObjectNode) example.get("request").deepCopy();
            copy.put("registerId", store.register().toString());
            assertThat(pushBatch(store.device(), copy)).as(name).doesNotContain("quarantined", "rejected");
            pushed++;
        }

        assertThat(pushed).isGreaterThanOrEqualTo(3);
        UUID customerId = UUID.fromString("0193a5c0-0000-7000-8000-000000002001");
        assertThat(balance(store.tenant(), customerId)).isEqualTo(10_000 - 5_000);
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_payment WHERE tenant_id = ? AND method = 'layaway'", Integer.class,
                store.tenant())).isOne();
    }

    // helpers ---------------------------------------------------------------------------------------------------

    private long balance(UUID customerId) {
        Long balance = admin.queryForObject("""
                SELECT coalesce(sum(CASE kind WHEN 'charge' THEN amount_cents ELSE -amount_cents END), 0)
                FROM account_entry WHERE customer_id = ?
                """, Long.class, customerId);
        return balance == null ? 0 : balance;
    }

    /** The balance of a customer of one business. The contract cases use fixed ids that other classes push too. */
    private long balance(UUID tenant, UUID customerId) {
        Long balance = admin.queryForObject("""
                SELECT coalesce(sum(CASE kind WHEN 'charge' THEN amount_cents ELSE -amount_cents END), 0)
                FROM account_entry WHERE tenant_id = ? AND customer_id = ?
                """, Long.class, tenant, customerId);
        return balance == null ? 0 : balance;
    }

    private int overLimitAudits(Store store) {
        Integer count = admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'credit.over_limit'",
                Integer.class, store.tenant());
        return count == null ? 0 : count;
    }

    /** A sale of 116.00 pesos with {@code cashCents} in cash and the rest on the customer's credit. */
    private ObjectNode saleOn(UUID customerId, UUID saleId, long folio, String at, long cashCents, UUID creditPartId) {
        ObjectNode payload = json.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", folio);
        payload.put("cashSessionId", Uuid7.next().toString());
        payload.put("cashierId", Uuid7.next().toString());
        payload.put("completedAt", at);
        payload.put("subtotalCents", 10_000);
        payload.put("taxCents", 1_600);
        payload.put("totalCents", SALE_TOTAL_CENTS);
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("id", Uuid7.next().toString());
        line.put("lineNumber", 1);
        line.put("productId", Uuid7.next().toString());
        line.put("productName", "Cable THW");
        line.put("unit", "meter");
        line.put("quantityMilli", 3275);
        line.put("unitPriceE4", 125_000);
        line.put("taxFactor", "rate");
        line.put("taxRateBp", 1600);
        line.put("subtotalCents", 10_000);
        line.put("taxCents", 1_600);
        line.put("lineTotalCents", SALE_TOTAL_CENTS);
        ArrayNode payments = payload.putArray("payments");
        if (cashCents > 0) {
            payment(payments.addObject(), Uuid7.next(), "cash", cashCents);
        }
        payment(payments.addObject(), creditPartId, "account", SALE_TOTAL_CENTS - cashCents);
        if (customerId != null) {
            payload.put("customerId", customerId.toString());
        }
        return operation("sale.completed", at, payload);
    }

    private static void payment(ObjectNode node, UUID id, String method, long cents) {
        node.put("id", id.toString());
        node.put("method", method);
        node.put("amountCents", cents);
        node.putNull("reference");
    }

    private ObjectNode accountPayment(UUID customerId, String method, long cents, String reference, String at) {
        ObjectNode payload = json.createObjectNode();
        payload.put("paymentId", Uuid7.next().toString());
        payload.put("customerId", customerId.toString());
        payload.put("cashSessionId", Uuid7.next().toString());
        payload.put("method", method);
        payload.put("amountCents", cents);
        if (reference == null) {
            payload.putNull("reference");
        } else {
            payload.put("reference", reference);
        }
        payload.put("recordedBy", Uuid7.next().toString());
        payload.put("recordedAt", at);
        return operation("account_payment.recorded", at, payload);
    }

    private ObjectNode refundToAccount(ObjectNode sale, long cents, String at) {
        JsonNode sold = sale.get("payload");
        ObjectNode payload = json.createObjectNode();
        payload.put("returnId", Uuid7.next().toString());
        payload.put("saleId", sold.get("saleId").asString());
        payload.put("cashSessionId", Uuid7.next().toString());
        payload.put("requestedBy", Uuid7.next().toString());
        payload.put("authorizedBy", Uuid7.next().toString());
        payload.put("reason", "No era la medida");
        payload.put("totalCents", cents);
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("id", Uuid7.next().toString());
        line.put("saleLineId", sold.get("lines").get(0).get("id").asString());
        line.put("quantityMilli", 1000);
        line.put("refundCents", cents);
        ObjectNode refund = payload.putArray("refunds").addObject();
        payment(refund, Uuid7.next(), "account", cents);
        return operation("return.registered", at, payload);
    }

    private long deviceSeq = 1;

    private ObjectNode operation(String type, String at, ObjectNode payload) {
        ObjectNode operation = json.createObjectNode();
        operation.put("opId", Uuid7.next().toString());
        operation.put("deviceSeq", deviceSeq++);
        operation.put("type", type);
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", at);
        operation.set("payload", payload);
        return operation;
    }

    private ObjectNode batch(UUID register, ObjectNode operation) {
        ObjectNode batch = json.createObjectNode();
        batch.put("registerId", register.toString());
        batch.putArray("operations").add(operation);
        return batch;
    }

    private List<String> push(Store store, ObjectNode operation) {
        return pushBatch(store.device(), batch(store.register(), operation));
    }

    /** Pushes an operation the schema may refuse, so the answer can be a rejection of the whole batch. */
    private List<String> pushRaw(Store store, ObjectNode operation) {
        var result = client.post().uri("/sync/push").header("Authorization", "Device " + store.device())
                .contentType(MediaType.APPLICATION_JSON).body(batch(store.register(), operation).toString()).exchange()
                .expectBody(String.class).returnResult();
        if (result.getStatus().value() != 200) {
            return List.of("quarantined");
        }
        return statuses(result.getResponseBody());
    }

    private List<String> pushBatch(String device, ObjectNode batch) {
        String body = client.post().uri("/sync/push").header("Authorization", "Device " + device)
                .contentType(MediaType.APPLICATION_JSON).body(batch.toString()).exchange()
                .expectStatus().isOk().expectBody(String.class).returnResult().getResponseBody();
        return statuses(body);
    }

    private List<String> statuses(String body) {
        List<String> statuses = new ArrayList<>();
        json.readTree(body).get("results").forEach(result -> statuses.add(result.get("status").asString()));
        return statuses;
    }

    private static JsonNode read(String resource) throws IOException {
        try (InputStream cases = ReceivablesApiTest.class.getResourceAsStream(resource)) {
            return JsonMapper.builder().build().readTree(Objects.requireNonNull(cases, resource));
        }
    }
}
