package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.sales.WebSales;
import io.github.mauriciotorrez1.pos.core.sales.WebSales.WebSaleView;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Turns a paid web order into its sale (F3-06, ADR 0165). In one transaction the sale is stored with the id of the
 * order, its lines take the stock out of the ledger, and every reservation of the order is released as
 * {@code fulfilled}, so the stock is never counted twice nor freed before the sale holds it. The id of the order is the
 * key: a repeated or concurrent delivery of the same payment finds the sale already there and changes nothing.
 */
@Service
public class WebOrderSales {

    /** What a call did. */
    public enum Outcome {
        /** The sale was stored and the reservations released. */
        SOLD,
        /** The order already had its sale; nothing changed. */
        ALREADY_SOLD,
        /** The order is not paid, so it has no sale; nothing changed. */
        NOT_PAID,
        /** The business has no such order. */
        NOT_FOUND
    }

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final WebSales sales;
    private final Clock clock;

    WebOrderSales(JdbcTemplate jdbc, TransactionTemplate transaction, WebSales sales, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.sales = sales;
        this.clock = clock;
    }

    private record PaidOrder(String status, Instant paidAt, String paymentReference) {
    }

    /**
     * Stores the sale of a paid order, once. Call it with the business of the order pinned.
     *
     * @param orderId the order
     * @return what happened
     */
    public Outcome sell(UUID orderId) {
        TenantContext.current().orElseThrow(() -> new IllegalStateException("Pin the business first"));
        return transaction.execute(status -> {
            // The row lock makes a second delivery wait for the first and then see its sale.
            List<PaidOrder> rows = jdbc.query(
                    "SELECT status, paid_at, payment_reference FROM web_order WHERE id = ? FOR UPDATE",
                    (rs, row) -> new PaidOrder(rs.getString("status"),
                            rs.getTimestamp("paid_at") == null ? null : rs.getTimestamp("paid_at").toInstant(),
                            rs.getString("payment_reference")), orderId);
            if (rows.isEmpty()) {
                return Outcome.NOT_FOUND;
            }
            PaidOrder order = rows.getFirst();
            if (!"paid".equals(order.status())) {
                return Outcome.NOT_PAID;
            }
            if (sales.find(orderId).isPresent()) {
                return Outcome.ALREADY_SOLD;
            }
            sales.record(new WebSales.WebSale(orderId, order.paidAt(), order.paymentReference(), lines(orderId)));
            jdbc.update("""
                    INSERT INTO stock_reservation_release (reservation_id, reason, released_at)
                    SELECT r.id, 'fulfilled', ? FROM stock_reservation r WHERE r.order_id = ?
                    ON CONFLICT DO NOTHING
                    """, Timestamp.from(clock.instant()), orderId);
            return Outcome.SOLD;
        });
    }

    /**
     * The sale of an order, for the panel.
     *
     * @param orderId the order
     * @return its sale, or empty while it has none
     */
    public Optional<WebSaleView> saleOf(UUID orderId) {
        return sales.find(orderId);
    }

    private List<WebSales.Line> lines(UUID orderId) {
        return jdbc.query("""
                SELECT id, product_id, product_name, unit, quantity_milli, unit_price_e4, line_total_cents
                  FROM web_order_line WHERE order_id = ? ORDER BY position
                """, (rs, row) -> new WebSales.Line(rs.getObject("id", UUID.class), rs.getObject("product_id", UUID.class),
                rs.getString("product_name"), rs.getString("unit"), rs.getLong("quantity_milli"), rs.getLong("unit_price_e4"),
                rs.getLong("line_total_cents")), orderId);
    }
}
