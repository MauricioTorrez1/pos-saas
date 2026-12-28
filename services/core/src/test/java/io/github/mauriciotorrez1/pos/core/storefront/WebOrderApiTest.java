package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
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
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The checkout of the public storefront and the reservations it holds, over the real HTTP layer, permissions and
 * database (F3-03, F3-04, ADR 0162): prices come from the catalog, a retry never places a second order, the stock an
 * order holds is not offered, expiry gives it back exactly once, and the owner sees and cancels the orders.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "self-invoice.proof-of-work-bits=4",
        "storefront.orders-per-minute=100000",
        "storefront.orders-per-minute-per-storefront=100000",
        "storefront.orders.expire-every=1h"})
@AutoConfigureMockMvc
@RecordApplicationEvents
@Import(PostgresTestConfiguration.class)
class WebOrderApiTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String PHONE = "55 1234 5678";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    @Autowired
    private StorefrontSettings settingsService;

    @Autowired
    private WebOrderExpiry expiry;

    @Autowired
    private WebOrderPayments payments;

    @Autowired
    private StockReservations reservations;

    @Autowired
    private ApplicationEvents events;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final String slug = "pedidos-" + Long.toString(System.nanoTime(), 36);
    private final String otherSlug = "otros-" + Long.toString(System.nanoTime(), 36);

    private UUID hammer;
    private UUID wire;
    private UUID unpublished;

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio') ON CONFLICT DO NOTHING", business);
        }
        hammer = product(tenant, "Martillo de uña", "piece", 1_890_000);
        wire = product(tenant, "Cable calibre 12", "meter", 185_000);
        unpublished = product(tenant, "Martillo secreto", "piece", 500_000);
        receive(tenant, hammer, 20_000);
        receive(tenant, wire, 100_000);
        receive(tenant, unpublished, 10_000);
        settings(tenant, slug, 2_000);
        settings(otherTenant, otherSlug, 0);
        publish(tenant, hammer, null);
        publish(tenant, wire, 0L);
    }

    @Test
    void aBuyerPlacesAnOrderThatHoldsItsStockAndSeesNoContactData() throws Exception {
        MvcResult placed = place(Uuid7.next(), order(Map.of(hammer, 15_000L), "pickup"));
        assertThat(placed.getResponse().getStatus()).isEqualTo(201);
        assertThat(placed.getResponse().getHeader("Cache-Control")).contains("no-store");
        JsonNode order = JSON.readTree(placed.getResponse().getContentAsString());
        assertThat(order.get("status").asString()).isEqualTo("awaiting_payment");
        assertThat(order.get("totalCents").asLong()).as("15 × $189.00").isEqualTo(283_500);
        assertThat(order.get("lines").get(0).get("unitPriceE4").asLong()).isEqualTo(1_890_000);
        assertThat(order.get("contactName").asString()).isEqualTo("Ana López");
        String body = placed.getResponse().getContentAsString();
        assertThat(body).doesNotContain("5512345678").doesNotContain("ana@example.com").doesNotContain(tenant.toString());
        Instant placedAt = Instant.parse(order.get("placedAt").asString());
        assertThat(Duration.between(placedAt, Instant.parse(order.get("expiresAt").asString())))
                .as("the default reservation").isEqualTo(Duration.ofMinutes(30));

        // 20 on hand, margin 2, 15 held: 3 left, which is "few".
        assertThat(availability(hammer)).isEqualTo("low_stock");
        assertThat(admin.queryForObject("SELECT count(*) FROM stock_movement WHERE product_id = ?", Integer.class, hammer))
                .as("a reservation is not a movement").isZero();
        assertThat(admin.queryForObject("SELECT payment_reference FROM web_order WHERE id = ?::uuid", String.class,
                order.get("id").asString())).isEqualTo("fake_" + order.get("id").asString());

        JsonNode shown = ok("/public/storefronts/" + slug + "/orders/" + order.get("id").asString());
        assertThat(shown.get("totalCents").asLong()).isEqualTo(283_500);
        assertThat(events.stream(WebOrderEvent.Placed.class)).hasSize(1);
    }

    @Test
    void aRetryWithTheSameKeyGetsTheSameOrderAndAnotherCartIsRefused() throws Exception {
        UUID key = Uuid7.next();
        ObjectNode request = order(Map.of(hammer, 1_000L), "pickup");
        JsonNode first = JSON.readTree(place(key, request).getResponse().getContentAsString());
        MvcResult again = place(key, request);
        assertThat(again.getResponse().getStatus()).isEqualTo(200);
        assertThat(JSON.readTree(again.getResponse().getContentAsString()).get("id").asString())
                .isEqualTo(first.get("id").asString());
        assertThat(admin.queryForObject("SELECT count(*) FROM web_order WHERE tenant_id = ?", Integer.class, tenant))
                .isEqualTo(1);

        MvcResult other = place(key, order(Map.of(hammer, 2_000L), "pickup"));
        assertThat(other.getResponse().getStatus()).isEqualTo(409);
        assertThat(code(other)).isEqualTo("idempotency_conflict");

        MvcResult noKey = mvc.perform(post("/public/storefronts/" + slug + "/orders")
                .contentType(MediaType.APPLICATION_JSON).content(solved(request).toString())).andReturn();
        assertThat(noKey.getResponse().getStatus()).isEqualTo(422);
    }

    @Test
    void pricesComeFromTheCatalogAndEveryFieldIsChecked() throws Exception {
        ObjectNode request = order(Map.of(wire, 2_500L), "pickup");
        ((ObjectNode) request.get("lines").get(0)).put("unitPriceE4", 1);
        JsonNode order = JSON.readTree(place(Uuid7.next(), request).getResponse().getContentAsString());
        assertThat(order.get("totalCents").asLong()).as("2.5 m × $18.50, the catalog's price").isEqualTo(4_625);

        assertThat(code(place(Uuid7.next(), order(Map.of(hammer, 1_500L), "pickup")))).as("half a piece")
                .isEqualTo("invalid_order");
        assertThat(code(place(Uuid7.next(), order(Map.of(hammer, 0L), "pickup")))).isEqualTo("invalid_order");
        MvcResult hidden = place(Uuid7.next(), order(Map.of(unpublished, 1_000L), "pickup"));
        assertThat(hidden.getResponse().getStatus()).isEqualTo(409);
        assertThat(code(hidden)).isEqualTo("product_unavailable");
        MvcResult tooMany = place(Uuid7.next(), order(Map.of(hammer, 19_000L), "pickup"));
        assertThat(code(tooMany)).as("20 on hand minus a margin of 2").isEqualTo("insufficient_stock");
        assertThat(JSON.readTree(tooMany.getResponse().getContentAsString()).get("productIds").get(0).asString())
                .isEqualTo(hammer.toString());
        assertThat(code(place(Uuid7.next(), order(Map.of(hammer, 1_000L), "delivery")))).as("no delivery yet")
                .isEqualTo("invalid_order");

        TenantContext.runAs(tenant, () -> orderSettingsService.changeSettings(
                new OrderViews.OrderSettings(15, true, true, 5_000, "Centro"), Uuid7.next()));
        ObjectNode delivery = order(Map.of(hammer, 1_000L), "delivery");
        assertThat(code(place(Uuid7.next(), delivery))).as("no address").isEqualTo("invalid_order");
        delivery.put("deliveryAddress", "Hidalgo 12, Centro");
        JsonNode delivered = JSON.readTree(place(Uuid7.next(), delivery).getResponse().getContentAsString());
        assertThat(delivered.get("deliveryFeeCents").asLong()).isEqualTo(5_000);
        assertThat(delivered.get("totalCents").asLong()).isEqualTo(18_900 + 5_000);
        assertThat(Duration.between(Instant.parse(delivered.get("placedAt").asString()),
                Instant.parse(delivered.get("expiresAt").asString()))).isEqualTo(Duration.ofMinutes(15));
        JsonNode checkout = ok("/public/storefronts/" + slug + "/checkout");
        assertThat(checkout.get("deliveryEnabled").asBoolean()).isTrue();
        assertThat(checkout.get("deliveryArea").asString()).isEqualTo("Centro");
    }

    @Test
    void anOrderNeedsTheSolvedBotChallengeOnce() throws Exception {
        ObjectNode request = order(Map.of(hammer, 1_000L), "pickup");
        request.put("challenge", "nada").put("solution", "0");
        MvcResult refused = mvc.perform(post("/public/storefronts/" + slug + "/orders").header("Idempotency-Key", Uuid7.next())
                .contentType(MediaType.APPLICATION_JSON).content(request.toString())).andReturn();
        assertThat(refused.getResponse().getStatus()).isEqualTo(403);

        ObjectNode solved = solved(order(Map.of(hammer, 1_000L), "pickup"));
        assertThat(placeRaw(Uuid7.next(), solved).getResponse().getStatus()).isEqualTo(201);
        assertThat(placeRaw(Uuid7.next(), solved).getResponse().getStatus()).as("a spent challenge").isEqualTo(403);
    }

    @Test
    void expiryGivesTheStockBackExactlyOnce() throws Exception {
        JsonNode order = JSON.readTree(place(Uuid7.next(), order(Map.of(hammer, 18_000L), "pickup"))
                .getResponse().getContentAsString());
        UUID orderId = UUID.fromString(order.get("id").asString());
        assertThat(availability(hammer)).isEqualTo("out_of_stock");
        assertThat(code(place(Uuid7.next(), order(Map.of(hammer, 1_000L), "pickup")))).isEqualTo("insufficient_stock");

        Instant later = Instant.parse(order.get("expiresAt").asString()).plusSeconds(1);
        assertThat(reservedAt(later)).as("lapsed before the sweep").containsEntry(hammer, 0L);
        assertThat(TenantContext.callWithout(expiry::dueTenants)).as("nothing due yet").doesNotContain(tenant);

        assertThat(TenantContext.callAs(tenant, () -> expiry.expireDue(later))).containsExactly(orderId);
        assertThat(TenantContext.callAs(tenant, () -> expiry.expireDue(later))).as("idempotent").isEmpty();
        assertThat(admin.queryForObject("SELECT status FROM web_order WHERE id = ?", String.class, orderId))
                .isEqualTo("expired");
        assertThat(admin.queryForList("""
                SELECT x.reason FROM stock_reservation_release x JOIN stock_reservation r ON r.id = x.reservation_id
                 WHERE r.order_id = ?""", String.class, orderId)).containsExactly("expired");
        assertThat(availability(hammer)).isEqualTo("in_stock");
        assertThat(events.stream(WebOrderEvent.Expired.class).map(WebOrderEvent::orderId)).containsExactly(orderId);

        JsonNode detail = owner(get("/storefront/orders/" + orderId));
        assertThat(detail.get("summary").get("status").asString()).isEqualTo("expired");
        assertThat(detail.get("reservations").get(0).get("state").asString()).isEqualTo("released");
        assertThat(detail.get("reservations").get(0).get("releaseReason").asString()).isEqualTo("expired");
        assertThat(TenantContext.callAs(tenant, () -> payments.confirmPaid(orderId, "fake_" + orderId)))
                .as("a payment after expiry is refunded, not taken").isEqualTo(WebOrderPayments.Outcome.LATE);
    }

    @Test
    void aPaidOrderKeepsHoldingItsStockPastTheExpiry() throws Exception {
        JsonNode order = JSON.readTree(place(Uuid7.next(), order(Map.of(hammer, 5_000L), "pickup"))
                .getResponse().getContentAsString());
        UUID orderId = UUID.fromString(order.get("id").asString());
        assertThat(TenantContext.callAs(tenant, () -> payments.confirmPaid(orderId, "otra-referencia")))
                .as("another payment").isEqualTo(WebOrderPayments.Outcome.NOT_FOUND);
        assertThat(TenantContext.callAs(tenant, () -> payments.confirmPaid(orderId, "fake_" + orderId)))
                .isEqualTo(WebOrderPayments.Outcome.PAID);
        assertThat(TenantContext.callAs(tenant, () -> payments.confirmPaid(orderId, "fake_" + orderId)))
                .isEqualTo(WebOrderPayments.Outcome.ALREADY_PAID);
        assertThat(TenantContext.callAs(otherTenant, () -> payments.confirmPaid(orderId, "fake_" + orderId)))
                .as("another business").isEqualTo(WebOrderPayments.Outcome.NOT_FOUND);

        Instant later = Instant.parse(order.get("expiresAt").asString()).plus(Duration.ofHours(1));
        assertThat(TenantContext.callAs(tenant, () -> expiry.expireDue(later))).isEmpty();
        // Its sale (F3-06, ADR 0165) takes the stock over from the reservation: the ledger holds it, not the reservation.
        awaitReleased(orderId);
        assertThat(reservedAt(later)).containsEntry(hammer, 0L);
        assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM sale_line WHERE sale_id = ?", Long.class, orderId))
                .isEqualTo(5_000L);
        assertThat(ok("/public/storefronts/" + slug + "/orders/" + orderId).get("status").asString()).isEqualTo("paid");
        assertThat(events.stream(WebOrderEvent.Paid.class)).hasSize(1);
        assertThat(code(owner(post("/storefront/orders/" + orderId + "/cancel"), 409))).isEqualTo("order_closed");
    }

    @Test
    void theOwnerSeesTheOrdersAndTheirReservationsAndCancelsOne() throws Exception {
        JsonNode order = JSON.readTree(place(Uuid7.next(), order(Map.of(hammer, 3_000L, wire, 1_250L), "pickup"))
                .getResponse().getContentAsString());
        String orderId = order.get("id").asString();

        ArrayNode listed = (ArrayNode) owner(get("/storefront/orders"));
        assertThat(listed).hasSize(1);
        assertThat(listed.get(0).get("contactPhone").asString()).isEqualTo("5512345678");
        assertThat(listed.get(0).get("lineCount").asInt()).isEqualTo(2);
        assertThat(owner(get("/storefront/orders").param("status", "paid"))).isEmpty();
        JsonNode detail = owner(get("/storefront/orders/" + orderId));
        assertThat(detail.get("contactEmail").asString()).isEqualTo("ana@example.com");
        assertThat(detail.get("reservations").findValuesAsString("state")).containsExactly("active", "active");

        JsonNode cancelled = owner(post("/storefront/orders/" + orderId + "/cancel"));
        assertThat(cancelled.get("summary").get("status").asString()).isEqualTo("cancelled");
        assertThat(cancelled.get("reservations").findValuesAsString("releaseReason"))
                .containsExactly("cancelled", "cancelled");
        assertThat(code(owner(post("/storefront/orders/" + orderId + "/cancel"), 409))).isEqualTo("order_closed");
        assertThat(availability(hammer)).isEqualTo("in_stock");
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'storefront.order.cancelled'",
                Integer.class, tenant)).isEqualTo(1);

        assertThat(mvc.perform(get("/storefront/orders/" + orderId).with(token(otherTenant, "owner"))).andReturn()
                .getResponse().getStatus()).as("another business").isEqualTo(404);
        assertThat(mvc.perform(get("/public/storefronts/" + otherSlug + "/orders/" + orderId)).andReturn()
                .getResponse().getStatus()).as("through another storefront").isEqualTo(404);
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(mvc.perform(get("/storefront/orders").with(token(tenant, role))).andReturn().getResponse()
                    .getStatus()).as(role).isEqualTo(403);
        }
    }

    @Test
    void theOwnerSetsHowTheStorefrontTakesOrders() throws Exception {
        assertThat(owner(get("/storefront/order-settings")).get("reservationMinutes").asInt()).isEqualTo(30);
        JsonNode changed = owner(put("/storefront/order-settings").contentType(MediaType.APPLICATION_JSON).content("""
                {"reservationMinutes":45,"pickupEnabled":false,"deliveryEnabled":true,"deliveryFeeCents":3500,
                 "deliveryArea":"  Colonia Centro  "}"""));
        assertThat(changed.get("deliveryArea").asString()).isEqualTo("Colonia Centro");
        assertThat(ok("/public/storefronts/" + slug + "/checkout").get("pickupEnabled").asBoolean()).isFalse();
        for (String bad : new String[] {
                "{\"reservationMinutes\":1,\"pickupEnabled\":true,\"deliveryEnabled\":false,\"deliveryFeeCents\":0}",
                "{\"reservationMinutes\":30,\"pickupEnabled\":false,\"deliveryEnabled\":false,\"deliveryFeeCents\":0}",
                "{\"reservationMinutes\":30,\"pickupEnabled\":true,\"deliveryEnabled\":false,\"deliveryFeeCents\":-1}"}) {
            assertThat(mvc.perform(put("/storefront/order-settings").with(token(tenant, "owner"))
                    .contentType(MediaType.APPLICATION_JSON).content(bad)).andReturn().getResponse().getStatus())
                    .as(bad).isEqualTo(422);
        }
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'storefront.order_settings.changed'
                """, Integer.class, tenant)).isEqualTo(1);
    }

    @Test
    void theDatabaseRefusesToRewriteAnOrderOrItsReservations() throws Exception {
        JsonNode order = JSON.readTree(place(Uuid7.next(), order(Map.of(hammer, 1_000L), "pickup"))
                .getResponse().getContentAsString());
        UUID orderId = UUID.fromString(order.get("id").asString());
        TenantContext.runAs(tenant, () -> {
            assertRefused(() -> app.update("UPDATE web_order SET total_cents = 1, subtotal_cents = 1 WHERE id = ?", orderId));
            assertRefused(() -> app.update("UPDATE stock_reservation SET quantity_milli = 1 WHERE order_id = ?", orderId));
            assertRefused(() -> app.update("DELETE FROM stock_reservation WHERE order_id = ?", orderId));
            assertRefused(() -> app.update("UPDATE web_order SET payment_provider = 'otro' WHERE id = ?", orderId));
            assertRefused(() -> app.update("DELETE FROM web_order WHERE id = ?", orderId));
        });
        TenantContext.runAs(tenant, () -> transaction.executeWithoutResult(status ->
                app.update("UPDATE web_order SET status = 'cancelled', closed_at = now() WHERE id = ?", orderId)));
        TenantContext.runAs(tenant, () -> assertRefused(() ->
                app.update("UPDATE web_order SET status = 'awaiting_payment', closed_at = NULL WHERE id = ?", orderId)));
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    @Autowired
    private WebOrderAdmin orderSettingsService;

    private Map<UUID, Long> reservedAt(Instant at) {
        return TenantContext.callAs(tenant, () -> transaction.execute(status ->
                reservations.activeMilli(List.of(hammer), at)));
    }

    /** The sale of a paid order is stored on its own thread after the payment commits. */
    private void awaitReleased(UUID orderId) throws InterruptedException {
        for (int attempt = 0; attempt < 100; attempt++) {
            Long released = admin.queryForObject("""
                    SELECT count(*) FROM stock_reservation_release x JOIN stock_reservation r ON r.id = x.reservation_id
                     WHERE r.order_id = ? AND x.reason = 'fulfilled'""", Long.class, orderId);
            if (released != null && released > 0) {
                return;
            }
            Thread.sleep(200);
        }
        throw new AssertionError("The paid order never became a sale");
    }

    private void assertRefused(Runnable statement) {
        try {
            transaction.executeWithoutResult(status -> statement.run());
        } catch (RuntimeException refused) {
            return;
        }
        throw new AssertionError("The database accepted the statement");
    }

    private ObjectNode order(Map<UUID, Long> lines, String fulfilment) {
        ObjectNode request = JSON.createObjectNode();
        ArrayNode items = request.putArray("lines");
        lines.entrySet().stream().sorted(Map.Entry.comparingByKey()).forEach(line -> items.addObject()
                .put("productId", line.getKey().toString()).put("quantityMilli", line.getValue()));
        return request.put("fulfilment", fulfilment).put("contactName", "Ana López").put("contactPhone", PHONE)
                .put("contactEmail", "ana@example.com");
    }

    private MvcResult place(UUID key, ObjectNode request) throws Exception {
        return placeRaw(key, solved(request.deepCopy()));
    }

    private MvcResult placeRaw(UUID key, ObjectNode request) throws Exception {
        return mvc.perform(post("/public/storefronts/" + slug + "/orders").header("Idempotency-Key", key.toString())
                .contentType(MediaType.APPLICATION_JSON).content(request.toString())).andReturn();
    }

    private ObjectNode solved(ObjectNode request) throws Exception {
        JsonNode challenge = ok("/public/storefronts/" + slug + "/orders/challenge");
        String text = challenge.get("challenge").asString();
        int bits = challenge.get("bits").asInt();
        for (int nonce = 0; ; nonce++) {
            if (leadingZeroBits(text + ":" + nonce, bits)) {
                return request.put("challenge", text).put("solution", String.valueOf(nonce));
            }
        }
    }

    private static boolean leadingZeroBits(String text, int bits) throws Exception {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        for (int bit = 0; bit < bits; bit++) {
            if ((hash[bit / 8] & (0x80 >>> (bit % 8))) != 0) {
                return false;
            }
        }
        return true;
    }

    private static String code(MvcResult result) throws Exception {
        return JSON.readTree(result.getResponse().getContentAsString()).get("code").asString();
    }

    private static String code(JsonNode problem) {
        return problem.get("code").asString();
    }

    private String availability(UUID product) throws Exception {
        // The public side keeps answers for 30 seconds; the test reads fresh ones.
        publicSide.forget();
        return ok("/public/storefronts/" + slug + "/products/" + product).get("availability").asString();
    }

    @Autowired
    private PublicStorefront publicSide;

    private JsonNode ok(String path) throws Exception {
        MvcResult result = mvc.perform(get(path)).andReturn();
        assertThat(result.getResponse().getStatus()).as(path + ": " + result.getResponse().getContentAsString())
                .isEqualTo(200);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode owner(org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request)
            throws Exception {
        return owner(request, 200);
    }

    private JsonNode owner(org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request,
            int expected) throws Exception {
        MvcResult result = mvc.perform(request.with(token(tenant, "owner"))).andReturn();
        assertThat(result.getResponse().getStatus()).as(result.getResponse().getContentAsString()).isEqualTo(expected);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private UUID product(UUID business, String name, String unit, long priceE4) {
        UUID id = Uuid7.next();
        TenantContext.runAs(business, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, unit_price_e4, unit_cost_e6)
                VALUES (?, ?, ?, ?, ?, 500000)""", id, name, unit, Uuid7.next(), priceE4)));
        return id;
    }

    private void receive(UUID business, UUID product, long milli) {
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', ?, 1000000, now())""", business, Uuid7.next(), Uuid7.next(), product, milli);
    }

    private void settings(UUID business, String storefront, long margin) {
        TenantContext.runAs(business, () -> settingsService.change(
                new StorefrontSettings.Settings(storefront, "Tienda", null, true, margin, 3_000), Uuid7.next()));
    }

    private void publish(UUID business, UUID product, Long margin) {
        TenantContext.runAs(business, () -> settingsService.publish(product,
                new StorefrontSettings.Publication(null, null, null, margin), Uuid7.next()));
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
