package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.branches.BranchStock;
import io.github.mauriciotorrez1.pos.core.branches.Branches;
import io.github.mauriciotorrez1.pos.core.sales.DailySales;
import io.github.mauriciotorrez1.pos.core.sales.SaleLookup;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * A paid web order becomes a sale (F3-06, ADR 0165): the sale of the register of the online shop takes the stock out
 * of the ledger, splits the VAT per line and records the web payment, while its reservations are released as
 * {@code fulfilled} in the same transaction. A repeated or concurrent delivery stores nothing twice, and a payment that
 * races the expiry either sells or expires the order, never both.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "storefront.orders-per-minute=100000",
        "storefront.orders-per-minute-per-storefront=100000",
        "storefront.orders.expire-every=1h"})
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class WebOrderSaleTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final ZoneId REGISTER_ZONE = ZoneId.of("America/Mexico_City");

    @Autowired
    private WebOrderPlacement placement;

    @Autowired
    private WebOrderPayments payments;

    @Autowired
    private WebOrderExpiry expiry;

    @Autowired
    private WebOrderSales sales;

    @Autowired
    private StorefrontSettings settings;

    @Autowired
    private BranchStock stock;

    @Autowired
    private StockReservations reservations;

    @Autowired
    private SaleLookup saleLookup;

    @Autowired
    private Branches branches;

    @Autowired
    private PlanLimits planLimits;

    @Autowired
    private ApplicationEventPublisher events;

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    private final UUID tenant = Uuid7.next();
    private final String slug = "venta-" + Long.toString(System.nanoTime(), 36);

    private UUID hammer;
    private UUID wire;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio')", tenant);
        TenantContext.runAs(tenant, () -> settings.change(
                new StorefrontSettings.Settings(slug, "Tienda", null, true, 0, 0), Uuid7.next()));
        hammer = product("Martillo de uña", "piece", 1_890_000, 20_000);
        wire = product("Cable calibre 12", "meter", 185_000, 100_000);
        admin.update("UPDATE product SET tax_factor = 'exempt', tax_rate_bp = 0 WHERE id = ?", wire);
    }

    @Test
    void aPaidOrderBecomesASaleWithItsVatPerLineAndTakesItsStock() throws Exception {
        UUID orderId = place(Map.of(hammer, 2_000L, wire, 1_500L));
        assertThat(onHand()).containsEntry(hammer, 20_000L);
        assertThat(pay(orderId)).isEqualTo(WebOrderPayments.Outcome.PAID);
        awaitSale(orderId);

        Map<String, Object> sale = admin.queryForMap("""
                SELECT s.folio, s.subtotal_cents, s.tax_cents, s.total_cents, s.business_date, s.cash_session_id,
                       r.code, r.kind, r.name, b.is_main
                  FROM sale s JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
                  JOIN branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
                 WHERE s.id = ?""", orderId);
        assertThat(sale).containsEntry("folio", 1L).containsEntry("code", "WEB").containsEntry("kind", "storefront")
                .containsEntry("name", "Tienda en línea").containsEntry("is_main", true)
                // 2 hammers at $189.00 with 16% VAT: 37800 = 32586 + 5214; 1.5 m of exempt wire at $18.50: 2775 + 0.
                .containsEntry("subtotal_cents", 35_361L).containsEntry("tax_cents", 5_214L)
                .containsEntry("total_cents", 40_575L);
        assertThat(sale.get("cash_session_id")).as("no cash moved").isNull();
        assertThat(admin.queryForList("""
                SELECT tax_factor || ':' || tax_rate_bp || ':' || subtotal_cents || '+' || tax_cents || '=' || line_total_cents
                  FROM sale_line WHERE sale_id = ? ORDER BY line_number""", String.class, orderId))
                .containsExactlyInAnyOrder("rate:1600:32586+5214=37800", "exempt:0:2775+0=2775");
        assertThat(admin.queryForList("SELECT method || ':' || amount_cents || ':' || reference FROM sale_payment WHERE sale_id = ?",
                String.class, orderId)).containsExactly("web:40575:fake_" + orderId);
        assertThat(admin.queryForList("""
                SELECT x.reason FROM stock_reservation_release x JOIN stock_reservation r ON r.id = x.reservation_id
                 WHERE r.order_id = ?""", String.class, orderId)).containsExactly("fulfilled", "fulfilled");

        assertThat(onHand()).as("the sale took the stock").containsEntry(hammer, 18_000L).containsEntry(wire, 98_500L);
        Map<UUID, Long> active = TenantContext.callAs(tenant, () -> transaction.execute(status ->
                reservations.activeMilli(List.of(hammer, wire), Instant.now())));
        assertThat(active)
                .as("and the reservations stopped holding it, so it is not counted twice")
                .containsEntry(hammer, 0L).containsEntry(wire, 0L);
        LocalDate today = LocalDate.now(REGISTER_ZONE);
        assertThat(TenantContext.callAs(tenant, () -> saleLookup.dailySales(today.minusDays(1), today.plusDays(1))))
                .as("the owner's reports count it").extracting(DailySales::totalCents).containsExactly(40_575L);

        JsonNode detail = owner("/storefront/orders/" + orderId);
        assertThat(detail.get("sale").get("id").asString()).isEqualTo(orderId.toString());
        assertThat(detail.get("sale").get("registerCode").asString()).isEqualTo("WEB");
        assertThat(detail.get("sale").get("folio").asLong()).isEqualTo(1L);
        assertThat(detail.get("reservations").get(0).get("releaseReason").asString()).isEqualTo("fulfilled");
        JsonNode webSale = owner("/storefront/orders/" + orderId + "/sale");
        assertThat(webSale.get("taxCents").asLong()).isEqualTo(5_214L);
        assertThat(webSale.get("lines")).hasSize(2);
        assertThat(webSale.get("payments").get(0).get("method").asString()).isEqualTo("web");

        UUID second = place(Map.of(hammer, 1_000L));
        assertThat(owner("/storefront/orders/" + second).get("sale").isNull()).as("not paid yet").isTrue();
        assertThat(status("/storefront/orders/" + second + "/sale")).isEqualTo(404);
        pay(second);
        awaitSale(second);
        assertThat(admin.queryForObject("SELECT folio FROM sale WHERE id = ?", Long.class, second)).isEqualTo(2L);
        assertThat(admin.queryForObject("SELECT count(*) FROM register WHERE tenant_id = ? AND kind = 'storefront'",
                Long.class, tenant)).as("one register of the online shop").isEqualTo(1L);
    }

    @Test
    void aRedeliveredPaymentStoresNothingTwice() {
        UUID orderId = place(Map.of(hammer, 3_000L));
        pay(orderId);
        awaitSale(orderId);

        assertThat(sell(orderId)).isEqualTo(WebOrderSales.Outcome.ALREADY_SOLD);
        // The outbox offers the same event again, as after a restart.
        TenantContext.runAs(tenant, () -> transaction.executeWithoutResult(status -> events.publishEvent(
                new WebOrderEvent.Paid(Uuid7.next(), tenant, WebOrderEvent.SCHEMA_VERSION, orderId, "fake_" + orderId,
                        Instant.now()))));
        pause();

        assertThat(admin.queryForObject("SELECT count(*) FROM sale WHERE op_id = ?", Long.class, orderId)).isEqualTo(1L);
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_line WHERE sale_id = ?", Long.class, orderId)).isEqualTo(1L);
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_payment WHERE sale_id = ?", Long.class, orderId)).isEqualTo(1L);
        assertThat(onHand()).containsEntry(hammer, 17_000L);
    }

    @Test
    void simultaneousDeliveriesSellTheOrderOnce() throws Exception {
        UUID orderId = place(Map.of(hammer, 1_000L));
        // Paid by hand, without the event, so only the four deliveries below compete.
        admin.update("UPDATE web_order SET status = 'paid', paid_at = now() WHERE id = ?", orderId);
        int deliveries = 4;
        ExecutorService pool = Executors.newFixedThreadPool(deliveries);
        try {
            CyclicBarrier together = new CyclicBarrier(deliveries);
            List<Future<WebOrderSales.Outcome>> outcomes = new ArrayList<>();
            for (int delivery = 0; delivery < deliveries; delivery++) {
                outcomes.add(pool.submit(() -> {
                    together.await(10, TimeUnit.SECONDS);
                    return sell(orderId);
                }));
            }
            List<WebOrderSales.Outcome> seen = new ArrayList<>();
            for (Future<WebOrderSales.Outcome> outcome : outcomes) {
                seen.add(outcome.get(30, TimeUnit.SECONDS));
            }
            assertThat(seen).containsOnlyOnce(WebOrderSales.Outcome.SOLD)
                    .filteredOn(outcome -> outcome != WebOrderSales.Outcome.SOLD)
                    .containsOnly(WebOrderSales.Outcome.ALREADY_SOLD);
        } finally {
            pool.shutdownNow();
        }
        assertThat(admin.queryForObject("SELECT count(*) FROM sale WHERE id = ?", Long.class, orderId)).isEqualTo(1L);
        assertThat(onHand()).containsEntry(hammer, 19_000L);
    }

    @Test
    void aPaymentThatRacesTheExpiryEitherSellsOrExpiresTheOrder() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int round = 0; round < 6; round++) {
                UUID orderId = place(Map.of(hammer, 1_000L));
                Instant due = admin.queryForObject("SELECT expires_at FROM web_order WHERE id = ?", Timestamp.class,
                        orderId).toInstant().plusSeconds(1);
                CyclicBarrier together = new CyclicBarrier(2);
                Future<WebOrderPayments.Outcome> paid = pool.submit(() -> {
                    together.await(10, TimeUnit.SECONDS);
                    return pay(orderId);
                });
                Future<List<UUID>> expired = pool.submit(() -> {
                    together.await(10, TimeUnit.SECONDS);
                    return TenantContext.callAs(tenant, () -> expiry.expireDue(due));
                });
                WebOrderPayments.Outcome payment = paid.get(30, TimeUnit.SECONDS);
                List<UUID> swept = expired.get(30, TimeUnit.SECONDS);
                String status = admin.queryForObject("SELECT status FROM web_order WHERE id = ?", String.class, orderId);
                if (payment == WebOrderPayments.Outcome.PAID) {
                    assertThat(swept).as("round " + round).doesNotContain(orderId);
                    assertThat(status).isEqualTo("paid");
                    awaitSale(orderId);
                    assertThat(releases(orderId)).containsExactly("fulfilled");
                } else {
                    assertThat(payment).as("round " + round).isEqualTo(WebOrderPayments.Outcome.LATE);
                    assertThat(swept).containsExactly(orderId);
                    assertThat(status).isEqualTo("expired");
                    assertThat(sell(orderId)).isEqualTo(WebOrderSales.Outcome.NOT_PAID);
                    assertThat(admin.queryForObject("SELECT count(*) FROM sale WHERE id = ?", Long.class, orderId)).isZero();
                    assertThat(releases(orderId)).containsExactly("expired");
                }
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void onlyAPaidOrderOfTheBusinessIsSold() {
        UUID orderId = place(Map.of(hammer, 1_000L));
        assertThat(sell(orderId)).isEqualTo(WebOrderSales.Outcome.NOT_PAID);
        assertThat(sell(Uuid7.next())).isEqualTo(WebOrderSales.Outcome.NOT_FOUND);
        UUID otherTenant = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otro')", otherTenant);
        pay(orderId);
        assertThat(TenantContext.callAs(otherTenant, () -> sales.sell(orderId))).isEqualTo(WebOrderSales.Outcome.NOT_FOUND);
    }

    @Test
    void theRegisterOfTheOnlineShopIsNeverEnrolledNorCounted() {
        UUID orderId = place(Map.of(hammer, 1_000L));
        long registersBefore = TenantContext.callAs(tenant, () -> planLimits.usage().usage().get(LimitedResource.REGISTERS));
        pay(orderId);
        awaitSale(orderId);
        UUID storefrontRegister = admin.queryForObject("SELECT id FROM register WHERE tenant_id = ? AND kind = 'storefront'",
                UUID.class, tenant);

        assertThat(TenantContext.callAs(tenant, () -> planLimits.usage().usage().get(LimitedResource.REGISTERS)))
                .as("not a register of the plan").isEqualTo(registersBefore);
        assertThat(TenantContext.callAs(tenant, branches::list)).flatExtracting(branch -> branch.registers())
                .as("not listed with the registers").noneMatch(register -> register.id().equals(storefrontRegister));
        assertThatThrownBy(() -> admin.update("INSERT INTO register_device (register_id, tenant_id, token_hash) VALUES (?, ?, ?)",
                storefrontRegister, tenant, "a".repeat(64))).hasMessageContaining("never enrolled");
        assertThatThrownBy(() -> admin.update("UPDATE register SET kind = 'device' WHERE id = ?", storefrontRegister))
                .hasMessageContaining("never changes kind");
    }

    private UUID place(Map<UUID, Long> lines) {
        OrderViews.PlaceOrderRequest request = new OrderViews.PlaceOrderRequest(lines.entrySet().stream()
                .map(line -> new OrderViews.LineRequest(line.getKey(), line.getValue())).toList(), "pickup", "Ana",
                "5512345678", null, null, null, "c", "s");
        return placement.place(slug, Uuid7.next(), request, () -> true).order().id();
    }

    private WebOrderPayments.Outcome pay(UUID orderId) {
        return TenantContext.callAs(tenant, () -> payments.confirmPaid(orderId, "fake_" + orderId));
    }

    private WebOrderSales.Outcome sell(UUID orderId) {
        return TenantContext.callAs(tenant, () -> sales.sell(orderId));
    }

    private Map<UUID, Long> onHand() {
        return TenantContext.callAs(tenant, () -> transaction.execute(status -> stock.onHandMilli(List.of(hammer, wire))));
    }

    private List<String> releases(UUID orderId) {
        return admin.queryForList("""
                SELECT x.reason FROM stock_reservation_release x JOIN stock_reservation r ON r.id = x.reservation_id
                 WHERE r.order_id = ?""", String.class, orderId);
    }

    /** The listener runs on its own thread after the payment commits. */
    private void awaitSale(UUID orderId) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (System.nanoTime() < deadline) {
            Long count = admin.queryForObject("SELECT count(*) FROM sale WHERE id = ?", Long.class, orderId);
            if (count != null && count == 1L && !releases(orderId).isEmpty()) {
                return;
            }
            pause();
        }
        throw new AssertionError("The paid order " + orderId + " never became a sale");
    }

    private static void pause() {
        try {
            Thread.sleep(200);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private JsonNode owner(String path) throws Exception {
        MvcResult result = mvc.perform(get(path).with(ownerToken())).andReturn();
        assertThat(result.getResponse().getStatus()).as(result.getResponse().getContentAsString()).isEqualTo(200);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private int status(String path) throws Exception {
        return mvc.perform(get(path).with(ownerToken())).andReturn().getResponse().getStatus();
    }

    private JwtRequestPostProcessor ownerToken() {
        String subject = "owner-" + tenant;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, 'owner', 'owner', ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), tenant, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", tenant.toString()).claim("aal", "aal2"));
    }

    private UUID product(String name, String unit, long priceE4, long receivedMilli) {
        UUID id = Uuid7.next();
        TenantContext.runAs(tenant, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, unit_price_e4, unit_cost_e6)
                VALUES (?, ?, ?, ?, ?, 500000)""", id, name, unit, Uuid7.next(), priceE4)));
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', ?, 1000000, now())""", tenant, Uuid7.next(), Uuid7.next(), id, receivedMilli);
        TenantContext.runAs(tenant, () -> settings.publish(id,
                new StorefrontSettings.Publication(null, null, null, null), Uuid7.next()));
        return id;
    }
}
