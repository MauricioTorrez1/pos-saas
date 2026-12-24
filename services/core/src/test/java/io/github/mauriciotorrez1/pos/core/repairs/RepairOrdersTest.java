package io.github.mauriciotorrez1.pos.core.repairs;

import static org.assertj.core.api.Assertions.assertThat;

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
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The repair orders through the real sync API and a real PostgreSQL (F2-17, F2-19, ADR 0132; F2-22, F2-23, ADR 0135): an
 * order and each change of state are kept once even when a register resends them, a transition the state machine does not
 * allow or that does not follow the stored state goes to quarantine, a folio belongs to one order, a spare part takes its
 * stock out of the ledger only while the device is repaired, a delivery keeps its charge and warranty when its amounts add
 * up and its payments in cash, card or transfer when they add up to the balance (F2-23b, ADR 0138), a warranty claim is
 * linked to a delivered order and delivered without a charge (F2-25), the tables only add rows and are isolated by business,
 * and the contract examples are accepted.
 */
class RepairOrdersTest extends SecuredApiTest {

    private static final String USER = "0193a5c0-0000-7000-8000-000000000040";

    @Autowired
    private JsonMapper json;

    private long deviceSeq = 1;

    private record Store(UUID tenant, UUID register, String device) {
    }

    private Store store() {
        UUID tenant = seedTenant();
        UUID register = Uuid7.next();
        return new Store(tenant, register, DeviceFixtures.enroll(admin, tenant, register));
    }

    @Test
    void anOrderIsKeptOnceEvenWhenTheRegisterResendsItWithAnotherOpId() {
        Store store = store();
        UUID order = Uuid7.next();
        ObjectNode received = received(order, "TLAP-RC1-00001");

        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received))).containsExactly("accepted");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received))).containsExactly("accepted");

        assertThat(admin.queryForObject("SELECT count(*) FROM repair_order WHERE tenant_id = ?", Integer.class, store.tenant())).isOne();
        assertThat(admin.queryForObject("SELECT folio FROM repair_order WHERE tenant_id = ? AND id = ?", String.class, store.tenant(), order))
                .isEqualTo("TLAP-RC1-00001");
    }

    @Test
    void theSameOperationTwiceIsADuplicate() {
        Store store = store();
        ObjectNode operation = operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(Uuid7.next(), "TLAP-RC1-00001"));

        assertThat(push(store, operation)).containsExactly("accepted");
        assertThat(push(store, operation)).containsExactly("duplicate");
    }

    @Test
    void theValidPathOfARepairIsKeptStepByStep() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));

        assertThat(push(store, change(order, "received", "diagnosing", null))).containsExactly("accepted");
        assertThat(push(store, change(order, "diagnosing", "quoted", 52000L))).containsExactly("accepted");
        assertThat(push(store, change(order, "quoted", "in_repair", null))).containsExactly("accepted");
        assertThat(push(store, change(order, "in_repair", "waiting_part", null))).containsExactly("accepted");
        assertThat(push(store, change(order, "waiting_part", "in_repair", null))).containsExactly("accepted");
        assertThat(push(store, change(order, "in_repair", "ready", null))).containsExactly("accepted");
        assertThat(push(store, change(order, "ready", "delivered", null))).containsExactly("accepted");

        assertThat(admin.queryForList("SELECT to_status FROM repair_status_change WHERE tenant_id = ? AND order_id = ? ORDER BY step",
                String.class, store.tenant(), order))
                .containsExactly("diagnosing", "quoted", "in_repair", "waiting_part", "in_repair", "ready", "delivered");
    }

    @Test
    void aTransitionTheStateMachineDoesNotAllowGoesToQuarantine() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));

        assertThat(push(store, change(order, "received", "delivered", null))).containsExactly("quarantined");
        assertThat(changes(store, order)).isZero();
    }

    @Test
    void aChangeThatDoesNotFollowTheStoredStateGoesToQuarantine() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));
        push(store, change(order, "received", "diagnosing", null));

        assertThat(push(store, change(order, "received", "diagnosing", null))).containsExactly("quarantined");
        assertThat(changes(store, order)).isOne();
    }

    @Test
    void aChangeResentWithAnotherOpIdIsKeptOnce() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));
        ObjectNode payload = changePayload(order, "received", "diagnosing", null);

        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_STATUS_CHANGED, payload))).containsExactly("accepted");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_STATUS_CHANGED, payload))).containsExactly("accepted");
        assertThat(changes(store, order)).isOne();
    }

    @Test
    void aChangeOfAnUnknownOrderAndASecondOrderWithTheSameFolioGoToQuarantine() {
        Store store = store();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(Uuid7.next(), "TLAP-RC1-00001")));

        assertThat(push(store, change(Uuid7.next(), "received", "diagnosing", null))).containsExactly("quarantined");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(Uuid7.next(), "TLAP-RC1-00001"))))
                .containsExactly("quarantined");
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_order WHERE tenant_id = ?", Integer.class, store.tenant())).isOne();
    }

    @Test
    void twoBusinessesMayUseTheSameFolio() {
        Store first = store();
        Store second = store();

        assertThat(push(first, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(Uuid7.next(), "TLAP-RC1-00001"))))
                .containsExactly("accepted");
        assertThat(push(second, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(Uuid7.next(), "TLAP-RC1-00001"))))
                .containsExactly("accepted");
    }

    @Test
    void aSparePartTakesItsStockOutOfTheLedgerAndPutsItBack() {
        Store store = store();
        UUID order = Uuid7.next();
        UUID product = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));
        moveToRepair(store, order);

        ObjectNode used = part(order, product, 2000);
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, used))).containsExactly("accepted");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, used))).containsExactly("accepted");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, part(order, product, -500)))).containsExactly("accepted");

        assertThat(admin.queryForObject("SELECT count(*) FROM repair_part WHERE tenant_id = ? AND order_id = ?", Integer.class, store.tenant(), order))
                .isEqualTo(2);
        assertThat(admin.queryForList("SELECT quantity_milli FROM stock_movement WHERE tenant_id = ? AND product_id = ? AND type = 'repair_part'",
                Long.class, store.tenant(), product)).containsExactlyInAnyOrder(-2000L, 500L);
        assertThat(admin.queryForObject("SELECT reason FROM stock_movement WHERE tenant_id = ? AND id = ?", String.class, store.tenant(),
                UUID.fromString(used.get("partId").asString()))).isEqualTo("Refacción de la reparación TLAP-RC1-00001");
    }

    @Test
    void aSparePartGoesToQuarantineWhenTheDeviceIsNotBeingRepairedOrMoreGoesBackThanWasUsed() {
        Store store = store();
        UUID order = Uuid7.next();
        UUID product = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));

        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, part(order, product, 1000)))).containsExactly("quarantined");
        moveToRepair(store, order);
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, part(order, product, 1000)));
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, part(order, product, -2000)))).containsExactly("quarantined");
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_PART_USED, part(Uuid7.next(), product, 1000)))).containsExactly("quarantined");

        assertThat(admin.queryForObject("SELECT count(*) FROM stock_movement WHERE tenant_id = ? AND product_id = ?", Integer.class, store.tenant(), product))
                .isOne();
    }

    @Test
    void aDeliveryKeepsWhatWasChargedAndTheLastDayOfItsWarranty() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));
        moveToRepair(store, order);
        push(store, change(order, "in_repair", "ready", null));

        assertThat(push(store, delivered(order, delivery(52000, 0, 52000, 30, "2027-01-25")))).containsExactly("accepted");

        Map<String, Object> stored = admin.queryForMap("""
                SELECT total_cents, balance_cents, warranty_days, warranty_until::text AS warranty_until FROM repair_delivery
                WHERE tenant_id = ? AND order_id = ?""", store.tenant(), order);
        assertThat(stored).containsEntry("total_cents", 52000L).containsEntry("balance_cents", 52000L).containsEntry("warranty_days", 30)
                .containsEntry("warranty_until", "2027-01-25");
    }

    @Test
    void aDeliveryWhoseAmountsDoNotAddUpGoesToQuarantineAndAnOldRegisterDeliversWithoutOne() {
        Store store = store();
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, "TLAP-RC1-00001")));
        moveToRepair(store, order);
        push(store, change(order, "in_repair", "ready", null));

        assertThat(push(store, delivered(order, delivery(52000, 0, 40000, 30, "2027-01-25")))).containsExactly("quarantined");
        assertThat(push(store, delivered(order, delivery(52000, 10000, 42000, 30, "2027-01-25")))).containsExactly("quarantined");
        assertThat(push(store, change(order, "ready", "delivered", null))).containsExactly("accepted");

        assertThat(admin.queryForObject("SELECT count(*) FROM repair_delivery WHERE tenant_id = ?", Integer.class, store.tenant())).isZero();
        assertThat(changes(store, order)).isEqualTo(5);
    }

    @Test
    void aDeliveryPaidInCashAndWithACardKeepsEachPaymentWithItsLocalFolio() {
        Store store = store();
        UUID order = readyOrder(store, "TLAP-RC1-00001");
        UUID movement = Uuid7.next();
        ObjectNode delivery = delivery(52000, 0, 52000, 30, "2027-01-25");
        delivery.put("cashMovementId", movement.toString());
        ArrayNode payments = delivery.putArray("payments");
        payments.add(payment("cash", 12000, null, null, movement));
        payments.add(payment("card_manual", 40000, "A48291", "TLAPC10000007", null));

        assertThat(push(store, delivered(order, delivery))).containsExactly("accepted");

        List<Map<String, Object>> stored = admin.queryForList("""
                SELECT method, amount_cents, reference, local_folio FROM repair_payment WHERE tenant_id = ? ORDER BY amount_cents""", store.tenant());
        assertThat(stored).extracting(row -> row.get("method")).containsExactly("cash", "card_manual");
        assertThat(stored.get(1)).containsEntry("amount_cents", 40000L).containsEntry("reference", "A48291").containsEntry("local_folio", "TLAPC10000007");
    }

    @Test
    void aBalancePaidByTransferNeedsNoCashMovement() {
        Store store = store();
        UUID order = readyOrder(store, "TLAP-RC1-00001");
        ObjectNode delivery = delivery(52000, 0, 52000, 30, "2027-01-25");
        delivery.putNull("cashMovementId");
        delivery.putArray("payments").add(payment("transfer", 52000, "SPEI-778812", null, null));

        assertThat(push(store, delivered(order, delivery))).containsExactly("accepted");

        assertThat(admin.queryForObject("SELECT cash_movement_id FROM repair_delivery WHERE tenant_id = ?", UUID.class, store.tenant())).isNull();
    }

    @Test
    void paymentsThatDoNotAddUpOrDoNotBringTheCashMovementOfTheDeliveryGoToQuarantine() {
        Store store = store();
        UUID order = readyOrder(store, "TLAP-RC1-00001");
        UUID movement = Uuid7.next();

        ObjectNode shortPayments = delivery(52000, 0, 52000, 30, "2027-01-25");
        shortPayments.putNull("cashMovementId");
        shortPayments.putArray("payments").add(payment("card_manual", 40000, "A48291", "TLAPC10000007", null));
        ObjectNode otherMovement = delivery(52000, 0, 52000, 30, "2027-01-25");
        otherMovement.put("cashMovementId", movement.toString());
        otherMovement.putArray("payments").add(payment("cash", 52000, null, null, Uuid7.next()));
        ObjectNode transferWithMovement = delivery(52000, 0, 52000, 30, "2027-01-25");
        transferWithMovement.putArray("payments").add(payment("transfer", 52000, "SPEI-1", null, null));

        assertThat(push(store, delivered(order, shortPayments))).containsExactly("quarantined");
        assertThat(push(store, delivered(order, otherMovement))).containsExactly("quarantined");
        assertThat(push(store, delivered(order, transferWithMovement))).containsExactly("quarantined");
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_payment WHERE tenant_id = ?", Integer.class, store.tenant())).isZero();
    }

    @Test
    void aWarrantyClaimIsLinkedToADeliveredOrderAndIsDeliveredWithoutACharge() {
        Store store = store();
        UUID original = readyOrder(store, "TLAP-RC1-00001");
        UUID early = Uuid7.next();
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, claim(early, "TLAP-RC1-00002", original, null))))
                .as("the original is not delivered yet").containsExactly("quarantined");
        push(store, delivered(original, delivery(52000, 0, 52000, 30, "2027-01-25")));

        UUID claim = Uuid7.next();
        UUID owner = UUID.fromString(USER);
        assertThat(push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, claim(claim, "TLAP-RC1-00003", original, owner))))
                .containsExactly("accepted");
        Map<String, Object> stored = admin.queryForMap(
                "SELECT warranty_of_order_id, warranty_authorized_by FROM repair_order WHERE tenant_id = ? AND id = ?", store.tenant(), claim);
        assertThat(stored).containsEntry("warranty_of_order_id", original).containsEntry("warranty_authorized_by", owner);

        moveToRepair(store, claim);
        push(store, change(claim, "in_repair", "ready", null));
        assertThat(push(store, delivered(claim, delivery(10000, 0, 10000, 30, "2027-02-25")))).containsExactly("quarantined");
        ObjectNode free = delivery(0, 0, 0, 30, "2027-02-25");
        free.putNull("cashMovementId");
        assertThat(push(store, delivered(claim, free))).containsExactly("accepted");
    }

    @Test
    void theTablesOnlyAddRowsAndEnforceRowLevelSecurity() {
        for (String table : List.of("repair_order", "repair_status_change", "repair_part", "repair_delivery", "repair_payment")) {
            assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', ?, 'UPDATE')", Boolean.class, table)).as(table).isFalse();
            assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', ?, 'DELETE')", Boolean.class, table)).as(table).isFalse();
            assertThat(admin.queryForObject("SELECT has_table_privilege('pos_app', ?, 'INSERT')", Boolean.class, table)).as(table).isTrue();
            assertThat(admin.queryForObject("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = ?",
                    Boolean.class, table)).as(table).isTrue();
        }
    }

    @Test
    void theContractExamplesOfTheRepairsAreAccepted() throws IOException {
        Store store = store();
        JsonNode cases = read("/contracts/cases/sync-push.json");
        int pushed = 0;
        for (JsonNode example : cases.get("requests")) {
            String name = example.get("name").asString();
            if (!name.contains("F2-17") && !name.contains("F2-19") && !name.contains("F2-22") && !name.contains("F2-25")) {
                continue;
            }
            ObjectNode copy = (ObjectNode) example.get("request").deepCopy();
            copy.put("registerId", store.register().toString());
            assertThat(pushBatch(store.device(), copy)).as(name).doesNotContain("quarantined", "rejected");
            pushed++;
        }

        assertThat(pushed).isEqualTo(6);
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_order WHERE tenant_id = ?", Integer.class, store.tenant())).isEqualTo(5);
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_status_change WHERE tenant_id = ?", Integer.class, store.tenant()))
                .isEqualTo(12);
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_part WHERE tenant_id = ?", Integer.class, store.tenant())).isEqualTo(3);
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_delivery WHERE tenant_id = ?", Integer.class, store.tenant())).isOne();
    }

    // helpers ---------------------------------------------------------------------------------------------------

    private UUID readyOrder(Store store, String folio) {
        UUID order = Uuid7.next();
        push(store, operation(RepairOperationRecorder.REPAIR_ORDER_RECEIVED, received(order, folio)));
        moveToRepair(store, order);
        push(store, change(order, "in_repair", "ready", null));
        return order;
    }

    private ObjectNode payment(String method, long amountCents, String reference, String localFolio, UUID cashMovementId) {
        ObjectNode payment = json.createObjectNode();
        payment.put("paymentId", Uuid7.next().toString());
        payment.put("method", method);
        payment.put("amountCents", amountCents);
        payment.put("reference", reference);
        payment.put("localFolio", localFolio);
        payment.put("cashMovementId", cashMovementId == null ? null : cashMovementId.toString());
        return payment;
    }

    private ObjectNode claim(UUID order, String folio, UUID original, UUID authorizedBy) {
        ObjectNode payload = received(order, folio);
        payload.putNull("estimateCents");
        ObjectNode warrantyOf = payload.putObject("warrantyOf");
        warrantyOf.put("orderId", original.toString());
        warrantyOf.put("authorizedBy", authorizedBy == null ? null : authorizedBy.toString());
        return payload;
    }

    private void moveToRepair(Store store, UUID order) {
        push(store, change(order, "received", "diagnosing", null));
        push(store, change(order, "diagnosing", "quoted", 52000L));
        push(store, change(order, "quoted", "in_repair", null));
    }

    private ObjectNode part(UUID order, UUID product, long quantityMilli) {
        ObjectNode payload = json.createObjectNode();
        payload.put("partId", Uuid7.next().toString());
        payload.put("orderId", order.toString());
        payload.put("productId", product.toString());
        payload.put("productName", "Carbones para taladro");
        payload.put("unit", "piece");
        payload.put("quantityMilli", quantityMilli);
        payload.put("unitPriceE4", 450000);
        payload.put("usedBy", USER);
        payload.put("usedAt", "2026-12-24T17:30:00.000Z");
        return payload;
    }

    private ObjectNode delivery(long totalCents, long depositCents, long balanceCents, int warrantyDays, String warrantyUntil) {
        ObjectNode delivery = json.createObjectNode();
        delivery.put("deliveryId", Uuid7.next().toString());
        delivery.put("totalCents", totalCents);
        delivery.put("depositCents", depositCents);
        delivery.put("balanceCents", balanceCents);
        delivery.put("cashMovementId", Uuid7.next().toString());
        delivery.put("warrantyDays", warrantyDays);
        delivery.put("warrantyUntil", warrantyUntil);
        return delivery;
    }

    private ObjectNode delivered(UUID order, ObjectNode delivery) {
        ObjectNode payload = changePayload(order, "ready", "delivered", null);
        payload.set("delivery", delivery);
        return operation(RepairOperationRecorder.REPAIR_ORDER_STATUS_CHANGED, payload);
    }

    private int changes(Store store, UUID order) {
        Integer found = admin.queryForObject("SELECT count(*) FROM repair_status_change WHERE tenant_id = ? AND order_id = ?", Integer.class,
                store.tenant(), order);
        return found == null ? 0 : found;
    }

    private ObjectNode received(UUID order, String folio) {
        ObjectNode payload = json.createObjectNode();
        payload.put("orderId", order.toString());
        payload.put("folio", folio);
        payload.putNull("customerId");
        payload.put("customerName", "Rosa Martínez");
        payload.put("customerPhone", "5512345678");
        payload.put("device", "Taladro Truper 1/2\"");
        payload.putNull("serialNumber");
        payload.putNull("accessories");
        payload.put("reportedFault", "No enciende");
        payload.putNull("condition");
        payload.put("estimateCents", 45000);
        payload.put("depositCents", 0);
        payload.putNull("cashMovementId");
        payload.put("receivedBy", USER);
        payload.put("receivedAt", "2026-12-24T16:00:00.000Z");
        return payload;
    }

    private ObjectNode change(UUID order, String from, String to, Long estimateCents) {
        return operation(RepairOperationRecorder.REPAIR_ORDER_STATUS_CHANGED, changePayload(order, from, to, estimateCents));
    }

    private ObjectNode changePayload(UUID order, String from, String to, Long estimateCents) {
        ObjectNode payload = json.createObjectNode();
        payload.put("changeId", Uuid7.next().toString());
        payload.put("orderId", order.toString());
        payload.put("fromStatus", from);
        payload.put("toStatus", to);
        if (estimateCents == null) {
            payload.putNull("estimateCents");
        } else {
            payload.put("estimateCents", estimateCents);
        }
        payload.putNull("note");
        payload.putNull("cashMovementId");
        payload.put("changedBy", USER);
        payload.putNull("authorizedBy");
        payload.put("changedAt", "2026-12-24T17:00:00.000Z");
        return payload;
    }

    private ObjectNode operation(String type, ObjectNode payload) {
        ObjectNode operation = json.createObjectNode();
        operation.put("opId", Uuid7.next().toString());
        operation.put("deviceSeq", deviceSeq++);
        operation.put("type", type);
        operation.put("schemaVersion", 1);
        operation.put("occurredAt", "2026-12-24T16:00:00.000Z");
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
        try (InputStream cases = RepairOrdersTest.class.getResourceAsStream(resource)) {
            return JsonMapper.builder().build().readTree(Objects.requireNonNull(cases, resource));
        }
    }
}
