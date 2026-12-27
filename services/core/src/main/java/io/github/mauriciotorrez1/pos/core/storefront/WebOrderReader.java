package io.github.mauriciotorrez1.pos.core.storefront;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Reads web orders of the business pinned in the caller's transaction (ADR 0162). An order still awaiting payment
 * after its expiry reads as {@code expired} even before the sweep closes it, because its stock is no longer held.
 */
@Component
class WebOrderReader {

    /** The columns every reading of an order needs. */
    private static final String ORDER_COLUMNS = """
            o.id, o.status, o.fulfilment, o.contact_name, o.contact_phone, o.contact_email, o.delivery_address, o.notes,
            o.subtotal_cents, o.delivery_fee_cents, o.total_cents, o.payment_provider, o.payment_reference,
            o.payment_url, o.placed_at, o.expires_at, o.paid_at, o.closed_at,
            (SELECT count(*) FROM web_order_line l WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id) AS line_count
            """;

    private final JdbcTemplate jdbc;

    WebOrderReader(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** An order row before its lines are read. */
    record Row(OrderViews.Summary summary, String contactEmail, String deliveryAddress, String notes,
               long subtotalCents, long deliveryFeeCents, String paymentProvider, String paymentReference,
               String paymentUrl, Instant paidAt, Instant closedAt) {
    }

    /**
     * Finds an order.
     *
     * @param orderId the order
     * @param now the instant that decides whether an unpaid order lapsed
     * @return the order, or empty when the business has none with that id
     */
    Optional<Row> find(UUID orderId, Instant now) {
        return jdbc.query("SELECT " + ORDER_COLUMNS + " FROM web_order o WHERE o.id = ?",
                (rs, row) -> row(rs, now), orderId).stream().findFirst();
    }

    /**
     * Lists the latest orders, optionally only those in one state.
     *
     * @param status a state, or {@code null} for all
     * @param limit the most orders
     * @param offset how many to skip
     * @param now the instant that decides whether an unpaid order lapsed
     * @return the orders, newest first
     */
    List<OrderViews.Summary> list(String status, int limit, int offset, Instant now) {
        Timestamp at = Timestamp.from(now);
        return jdbc.query("SELECT " + ORDER_COLUMNS + """
                  FROM web_order o
                 WHERE CAST(? AS text) IS NULL
                    OR (CAST(? AS text) = 'awaiting_payment' AND o.status = 'awaiting_payment' AND o.expires_at > ?)
                    OR (CAST(? AS text) = 'expired' AND (o.status = 'expired' OR (o.status = 'awaiting_payment' AND o.expires_at <= ?)))
                    OR (CAST(? AS text) NOT IN ('awaiting_payment', 'expired') AND o.status = CAST(? AS text))
                 ORDER BY o.placed_at DESC, o.id DESC
                 LIMIT ? OFFSET ?
                """, (rs, row) -> row(rs, now).summary(), status, status, at, status, at, status, status, limit, offset);
    }

    /**
     * The lines of an order, in the order they were placed.
     *
     * @param orderId the order
     * @return its lines
     */
    List<OrderViews.Line> lines(UUID orderId) {
        return jdbc.query("""
                SELECT product_id, product_name, unit, unit_price_e4, quantity_milli, line_total_cents
                  FROM web_order_line WHERE order_id = ? ORDER BY position
                """, (rs, row) -> new OrderViews.Line(rs.getObject("product_id", UUID.class),
                rs.getString("product_name"), rs.getString("unit"), rs.getLong("unit_price_e4"),
                rs.getLong("quantity_milli"), rs.getLong("line_total_cents")), orderId);
    }

    /**
     * The reservations of an order and what became of each.
     *
     * @param orderId the order
     * @param now the instant that decides whether a reservation lapsed
     * @return its reservations, in the order of its lines
     */
    List<OrderViews.Reservation> reservations(UUID orderId, Instant now) {
        return jdbc.query("""
                SELECT r.id, r.product_id, l.product_name, r.quantity_milli, r.expires_at, o.status,
                       x.reason, x.released_at
                  FROM stock_reservation r
                  JOIN web_order_line l ON l.tenant_id = r.tenant_id AND l.id = r.line_id
                  JOIN web_order o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
                  LEFT JOIN stock_reservation_release x ON x.tenant_id = r.tenant_id AND x.reservation_id = r.id
                 WHERE r.order_id = ?
                 ORDER BY l.position
                """, (rs, row) -> {
            Instant expiresAt = rs.getTimestamp("expires_at").toInstant();
            String reason = rs.getString("reason");
            Timestamp releasedAt = rs.getTimestamp("released_at");
            String state;
            if (reason != null) {
                state = "released";
            } else if ("paid".equals(rs.getString("status")) || expiresAt.isAfter(now)) {
                state = "active";
            } else {
                state = "lapsed";
            }
            return new OrderViews.Reservation(rs.getObject("id", UUID.class), rs.getObject("product_id", UUID.class),
                    rs.getString("product_name"), rs.getLong("quantity_milli"), expiresAt, state, reason,
                    releasedAt == null ? null : releasedAt.toInstant());
        }, orderId);
    }

    /**
     * The order as the buyer sees it.
     *
     * @param row the order
     * @return its public view
     */
    OrderViews.PublicOrder toPublic(Row row) {
        OrderViews.Summary summary = row.summary();
        return new OrderViews.PublicOrder(summary.id(), summary.status(), summary.fulfilment(), summary.contactName(),
                lines(summary.id()), row.subtotalCents(), row.deliveryFeeCents(), summary.totalCents(),
                summary.placedAt(), summary.expiresAt(),
                "awaiting_payment".equals(summary.status()) ? row.paymentUrl() : null);
    }

    private static Row row(ResultSet rs, Instant now) throws SQLException {
        Instant expiresAt = rs.getTimestamp("expires_at").toInstant();
        String status = rs.getString("status");
        if ("awaiting_payment".equals(status) && !expiresAt.isAfter(now)) {
            status = "expired";
        }
        OrderViews.Summary summary = new OrderViews.Summary(rs.getObject("id", UUID.class), status,
                rs.getString("fulfilment"), rs.getString("contact_name"), rs.getString("contact_phone"),
                rs.getLong("total_cents"), rs.getInt("line_count"), rs.getTimestamp("placed_at").toInstant(), expiresAt);
        return new Row(summary, rs.getString("contact_email"), rs.getString("delivery_address"), rs.getString("notes"),
                rs.getLong("subtotal_cents"), rs.getLong("delivery_fee_cents"), rs.getString("payment_provider"),
                rs.getString("payment_reference"), rs.getString("payment_url"), instant(rs, "paid_at"),
                instant(rs, "closed_at"));
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp value = rs.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }
}
