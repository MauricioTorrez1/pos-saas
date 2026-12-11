package io.github.mauriciotorrez1.pos.core.loyalty;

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
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The points ledger of the tradesmen club through the real sync API and a real PostgreSQL (F2-06, ADR 0101): every
 * movement is kept once and relayed to the registers, a second earn of the same sale is skipped, a movement of an unknown
 * customer goes to quarantine, the ledger cannot be edited, and the contract examples are accepted.
 */
class LoyaltyLedgerTest extends SecuredApiTest {

    @Autowired
    private JsonMapper json;

    private long deviceSeq = 1;

    private record Store(UUID tenant, Actor owner, UUID register, String device) {
    }

    private Store store() {
        UUID tenant = seedTenant();
        UUID register = Uuid7.next();
        return new Store(tenant, seedActor(tenant, Role.OWNER, true), register, DeviceFixtures.enroll(admin, tenant, register));
    }

    private UUID customer(Store store) {
        String body = client.post().uri("/customers").header("Authorization", store.owner().bearer())
                .header("Idempotency-Key", Uuid7.next().toString()).contentType(MediaType.APPLICATION_JSON)
                .body(json.writeValueAsString(Map.of("name", "Maestro Ramírez", "phone", "5512345678", "privacyAccepted", true)))
                .exchange().expectStatus().isCreated().expectBody(String.class).returnResult().getResponseBody();
        return UUID.fromString(json.readTree(body).get("id").asString());
    }

    @Test
    void aMovementIsKeptOnceAndRelayedToTheRegisters() {
        Store store = store();
        UUID customer = customer(store);
        ObjectNode earn = earn(customer, Uuid7.next(), Uuid7.next(), 10);

        assertThat(push(store, earn)).containsExactly("accepted");
        assertThat(push(store, earn)).containsExactly("duplicate");

        assertThat(balance(store, customer)).isEqualTo(10);
        String feed = admin.queryForObject("SELECT payload::text FROM sync_change WHERE tenant_id = ? AND entity_type = 'loyalty_entry'",
                String.class, store.tenant());
        assertThat(feed).contains("\"points\": 10", "\"kind\": \"earn\"", "\"valueCents\": null");
    }

    @Test
    void aSaleEarnsOnceEvenIfTwoRegistersWriteIt() {
        Store store = store();
        UUID customer = customer(store);
        UUID sale = Uuid7.next();

        push(store, earn(customer, Uuid7.next(), sale, 10));
        assertThat(push(store, earn(customer, Uuid7.next(), sale, 10))).containsExactly("accepted");

        assertThat(balance(store, customer)).isEqualTo(10);
        assertThat(admin.queryForObject("SELECT count(*) FROM sync_change WHERE tenant_id = ? AND entity_type = 'loyalty_entry'",
                Integer.class, store.tenant())).isOne();
    }

    @Test
    void theMovementOfAnUnknownCustomerGoesToQuarantine() {
        Store store = store();

        assertThat(push(store, earn(Uuid7.next(), Uuid7.next(), Uuid7.next(), 10))).containsExactly("quarantined");
        assertThat(admin.queryForObject("SELECT count(*) FROM loyalty_entry WHERE tenant_id = ?", Integer.class, store.tenant())).isZero();
    }

    @Test
    void theLedgerCannotBeEditedByTheApplicationAndEveryBusinessSeesOnlyItsOwn() {
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'loyalty_entry', 'UPDATE')", Boolean.class)).isFalse();
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'loyalty_entry', 'DELETE')", Boolean.class)).isFalse();
        assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', 'loyalty_entry', 'INSERT')", Boolean.class)).isTrue();
        assertThat(admin.queryForObject("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'loyalty_entry'",
                Boolean.class)).isTrue();
    }

    @Test
    void theContractExamplesOfTheClubAreAccepted() throws IOException {
        Store store = store();
        JsonNode cases = read("/contracts/cases/sync-push.json");
        int pushed = 0;
        for (JsonNode example : cases.get("requests")) {
            String name = example.get("name").asString();
            if (!name.contains("customer") && !name.contains("F2-06")) {
                continue;
            }
            ObjectNode copy = (ObjectNode) example.get("request").deepCopy();
            copy.put("registerId", store.register().toString());
            assertThat(pushBatch(store.device(), copy)).as(name).doesNotContain("quarantined", "rejected");
            pushed++;
        }

        assertThat(pushed).isGreaterThanOrEqualTo(3);
        UUID member = UUID.fromString("0193a5c0-0000-7000-8000-000000002001");
        assertThat(admin.queryForObject("SELECT count(*) FROM loyalty_entry WHERE tenant_id = ? AND customer_id = ?", Integer.class,
                store.tenant(), member)).isEqualTo(6);
        assertThat(balance(store, member)).isZero();
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_payment WHERE tenant_id = ? AND method = 'points'", Integer.class,
                store.tenant())).isOne();
    }

    // helpers ---------------------------------------------------------------------------------------------------

    private long balance(Store store, UUID customer) {
        Long points = admin.queryForObject("SELECT coalesce(sum(points), 0) FROM loyalty_entry WHERE tenant_id = ? AND customer_id = ?",
                Long.class, store.tenant(), customer);
        return points == null ? 0 : points;
    }

    private ObjectNode earn(UUID customer, UUID entryId, UUID saleId, long points) {
        ObjectNode payload = json.createObjectNode();
        payload.put("entryId", entryId.toString());
        payload.put("customerId", customer.toString());
        payload.put("kind", "earn");
        payload.put("points", points);
        payload.put("occurredAt", "2026-12-10T18:00:00.000Z");
        payload.put("expiresAt", "2027-06-10T18:00:00.000Z");
        payload.putNull("lotId");
        payload.put("saleId", saleId.toString());
        payload.putNull("returnId");
        payload.putNull("accountPaymentId");
        payload.putNull("valueCents");
        ObjectNode operation = json.createObjectNode();
        operation.put("opId", Uuid7.next().toString());
        operation.put("deviceSeq", deviceSeq++);
        operation.put("type", LoyaltyOperationRecorder.LOYALTY_ENTRY_RECORDED);
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", "2026-12-10T18:00:00.000Z");
        operation.set("payload", payload);
        return operation;
    }

    private List<String> push(Store store, ObjectNode operation) {
        ObjectNode batch = json.createObjectNode();
        batch.put("registerId", store.register().toString());
        batch.putArray("operations").add(operation);
        return pushBatch(store.device(), batch);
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
        try (InputStream cases = LoyaltyLedgerTest.class.getResourceAsStream(resource)) {
            return JsonMapper.builder().build().readTree(Objects.requireNonNull(cases, resource));
        }
    }
}
