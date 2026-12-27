package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.StockUnavailableException;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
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
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Two buyers check out the last piece at the same instant (F3-04, ADR 0162): exactly one gets it, the other is told
 * there is not enough, and the reservations never add up to more than the stock on hand.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "storefront.orders-per-minute=100000",
        "storefront.orders-per-minute-per-storefront=100000",
        "storefront.orders.expire-every=1h"})
@Import(PostgresTestConfiguration.class)
class WebOrderConcurrencyTest {

    private static final int ROUNDS = 8;
    private static final int BUYERS = 4;

    @Autowired
    private WebOrderPlacement placement;

    @Autowired
    private StorefrontSettings settings;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    private final UUID tenant = Uuid7.next();
    private final String slug = "ultima-" + Long.toString(System.nanoTime(), 36);

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio')", tenant);
        TenantContext.runAs(tenant, () -> settings.change(
                new StorefrontSettings.Settings(slug, "Tienda", null, true, 0, 0), Uuid7.next()));
    }

    @Test
    void simultaneousCheckoutsForTheLastPieceSellItOnce() throws Exception {
        ExecutorService buyers = Executors.newFixedThreadPool(BUYERS);
        try {
            for (int round = 0; round < ROUNDS; round++) {
                UUID lastPiece = productWithOnePiece("Pieza " + round);
                CyclicBarrier together = new CyclicBarrier(BUYERS);
                List<Future<Boolean>> attempts = new ArrayList<>();
                for (int buyer = 0; buyer < BUYERS; buyer++) {
                    attempts.add(buyers.submit(() -> {
                        together.await(10, TimeUnit.SECONDS);
                        try {
                            placement.place(slug, Uuid7.next(), request(lastPiece), () -> true);
                            return true;
                        } catch (StockUnavailableException soldOut) {
                            assertThat(soldOut.code()).isEqualTo("insufficient_stock");
                            return false;
                        }
                    }));
                }
                int won = 0;
                for (Future<Boolean> attempt : attempts) {
                    won += attempt.get(30, TimeUnit.SECONDS) ? 1 : 0;
                }
                assertThat(won).as("round " + round).isEqualTo(1);
                assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM stock_reservation WHERE product_id = ?",
                        Long.class, lastPiece)).as("never more than the one piece").isEqualTo(1_000L);
            }
        } finally {
            buyers.shutdownNow();
        }
    }

    @Test
    void twoCartsWithTheSameProductsInOppositeOrderNeverDeadlock() throws Exception {
        UUID first = productWithOnePiece("Primero");
        UUID second = productWithOnePiece("Segundo");
        ExecutorService buyers = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier together = new CyclicBarrier(2);
            List<Future<Boolean>> attempts = new ArrayList<>();
            for (List<UUID> cart : List.of(List.of(first, second), List.of(second, first))) {
                attempts.add(buyers.submit(() -> {
                    together.await(10, TimeUnit.SECONDS);
                    try {
                        placement.place(slug, Uuid7.next(), new OrderViews.PlaceOrderRequest(cart.stream()
                                .map(id -> new OrderViews.LineRequest(id, 1_000L)).toList(), "pickup", "Ana",
                                "5512345678", null, null, null, "c", "s"), () -> true);
                        return true;
                    } catch (StockUnavailableException soldOut) {
                        return false;
                    }
                }));
            }
            int won = 0;
            for (Future<Boolean> attempt : attempts) {
                won += attempt.get(30, TimeUnit.SECONDS) ? 1 : 0;
            }
            assertThat(won).isEqualTo(1);
        } finally {
            buyers.shutdownNow();
        }
    }

    private static OrderViews.PlaceOrderRequest request(UUID product) {
        return new OrderViews.PlaceOrderRequest(List.of(new OrderViews.LineRequest(product, 1_000L)), "pickup", "Ana",
                "5512345678", null, null, null, "c", "s");
    }

    private UUID productWithOnePiece(String name) {
        UUID id = Uuid7.next();
        TenantContext.runAs(tenant, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, unit_price_e4, unit_cost_e6)
                VALUES (?, ?, 'piece', ?, 100000, 500000)""", id, name, Uuid7.next())));
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', 1000, 1000000, now())""", tenant, Uuid7.next(), Uuid7.next(), id);
        TenantContext.runAs(tenant, () -> settings.publish(id,
                new StorefrontSettings.Publication(null, null, null, null), Uuid7.next()));
        return id;
    }
}
