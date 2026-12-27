package io.github.mauriciotorrez1.pos.core.storefront;

import java.time.Instant;
import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * The stock that web orders hold while they wait for payment (F3-04, ADR 0162). A reservation is not an inventory
 * movement: the ledger never sees it, and the web subtracts the active ones from what it offers. Every method joins
 * the caller's transaction and sees the business pinned there.
 */
@Component
class StockReservations {

    /**
     * Which reservations still hold stock at an instant: not released, and their order is either paid (the sale of
     * F3-06 takes it over) or awaiting payment before the reservation expires.
     */
    static final String ACTIVE = """
            FROM stock_reservation r
            JOIN web_order o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
            WHERE NOT EXISTS (SELECT 1 FROM stock_reservation_release x
                               WHERE x.tenant_id = r.tenant_id AND x.reservation_id = r.id)
              AND (o.status = 'paid' OR (o.status = 'awaiting_payment' AND r.expires_at > ?))
            """;

    private final JdbcTemplate jdbc;

    StockReservations(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * How much of some products the active reservations hold.
     *
     * @param productIds the products
     * @param now the instant that decides which reservations expired
     * @return the reserved quantity of each product in thousandths of its base unit; a product without one is 0
     */
    Map<UUID, Long> activeMilli(List<UUID> productIds, Instant now) {
        Map<UUID, Long> reserved = new LinkedHashMap<>();
        productIds.forEach(product -> reserved.put(product, 0L));
        if (productIds.isEmpty()) {
            return reserved;
        }
        jdbc.query("SELECT r.product_id, sum(r.quantity_milli) AS quantity " + ACTIVE
                        + " AND r.product_id = ANY (CAST(string_to_array(?, ',') AS uuid[])) GROUP BY r.product_id",
                rs -> {
                    reserved.put(rs.getObject("product_id", UUID.class), rs.getLong("quantity"));
                }, Timestamp.from(now), String.join(",", productIds.stream().map(UUID::toString).toList()));
        return reserved;
    }

    /**
     * Serializes every checkout that touches these products until the caller's transaction ends, so two orders for
     * the last piece cannot both see it free. The locks are taken in the order of the ids, so two checkouts with the
     * same products in another order never wait on each other forever.
     *
     * @param tenantId the business
     * @param productIds the products, in any order
     */
    void lock(UUID tenantId, List<UUID> productIds) {
        productIds.stream().distinct().sorted().forEach(product -> jdbc.query(
                "SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", rs -> {
                    // The lock is the point; the row says nothing.
                }, "web-stock:" + tenantId + ":" + product));
    }
}
