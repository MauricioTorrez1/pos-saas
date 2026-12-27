package io.github.mauriciotorrez1.pos.core.integrations;

import io.github.mauriciotorrez1.pos.core.branches.BranchStock;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What the public API of version 1 answers (F4-10, ADR 0154). It reads its own projections, not the internal records of
 * the catalog or the sales, so a change inside the core does not change the contract that programs of the business rely
 * on. Every read runs inside the business of the key, so row-level security keeps it there. Lists page by cursor: the
 * id of the last item, which is a UUIDv7 and so grows with time.
 */
@Service
public class PublicApiQueries {

    /** The most items a page may hold. */
    public static final int MAX_LIMIT = 200;

    private final JdbcTemplate jdbc;
    private final BranchStock stock;

    PublicApiQueries(JdbcTemplate jdbc, BranchStock stock) {
        this.jdbc = jdbc;
        this.stock = stock;
    }

    /**
     * A product with its codes and its price.
     *
     * @param id          the product
     * @param name        its name
     * @param status      {@code active} or {@code inactive}
     * @param unit        {@code piece}, {@code meter}, {@code kilogram} or {@code liter}
     * @param unitPriceE4 the price per unit with VAT, in ten-thousandths of a peso (ADR 0011)
     * @param taxFactor   {@code rate} or {@code exempt}
     * @param taxRateBp   the VAT rate in basis points, such as 1600
     * @param codes       its barcodes and alternate codes
     * @param updatedAt   when it last changed
     */
    public record ApiProduct(UUID id, String name, String status, String unit, long unitPriceE4, String taxFactor,
                             int taxRateBp, List<String> codes, Instant updatedAt) {
    }

    /**
     * The stock of a product.
     *
     * @param productId      the product
     * @param name           its name, or {@code null} if the catalog does not have it
     * @param unit           its unit, or {@code null}
     * @param totalMilli     the stock of the business in thousandths, what is in transit included
     * @param inTransitMilli what travels between two branches
     * @param byBranchMilli  the stock in each branch, by branch id
     */
    public record ApiStock(UUID productId, String name, String unit, long totalMilli, long inTransitMilli,
                           Map<UUID, Long> byBranchMilli) {
    }

    /**
     * A completed sale.
     *
     * @param id            the sale
     * @param folio         its folio on the register
     * @param registerId    the register that sold it
     * @param completedAt   when it was charged
     * @param subtotalCents what it cost before VAT, in cents
     * @param taxCents      its VAT, in cents
     * @param totalCents    what the customer paid, in cents
     * @param lines         its lines; empty in a list
     * @param payments      its payments; empty in a list
     */
    public record ApiSale(UUID id, long folio, UUID registerId, Instant completedAt, long subtotalCents, long taxCents,
                          long totalCents, List<ApiSaleLine> lines, List<ApiPayment> payments) {
    }

    /**
     * A line of a sale.
     *
     * @param productId      the product
     * @param productName    the name printed on the ticket
     * @param unit           its unit
     * @param quantityMilli  the quantity in thousandths
     * @param unitPriceE4    the unit price with VAT, in ten-thousandths of a peso
     * @param lineTotalCents what the line cost, in cents
     */
    public record ApiSaleLine(UUID productId, String productName, String unit, long quantityMilli, long unitPriceE4,
                              long lineTotalCents) {
    }

    /**
     * A payment of a sale.
     *
     * @param method      {@code cash}, {@code transfer}, {@code card} or {@code card_manual}
     * @param amountCents the amount, in cents
     */
    public record ApiPayment(String method, long amountCents) {
    }

    /**
     * A page of a list.
     *
     * @param items      the items
     * @param nextCursor what to send as {@code after} for the next page, or {@code null} on the last page
     * @param <T>        the kind of item
     */
    public record Page<T>(List<T> items, UUID nextCursor) {
    }

    /**
     * Lists the products that were not deleted, by id.
     *
     * @param after the cursor of the previous page, or {@code null} for the first one
     * @param limit how many, from 1 to {@link #MAX_LIMIT}
     * @return the page
     */
    @Transactional(readOnly = true)
    public Page<ApiProduct> products(UUID after, int limit) {
        int size = checkLimit(limit);
        List<ApiProduct> rows = jdbc.query(PRODUCTS + " WHERE p.deleted_at IS NULL AND (?::uuid IS NULL OR p.id > ?) ORDER BY p.id LIMIT ?",
                PublicApiQueries::product, after, after, size + 1);
        return page(rows, size, ApiProduct::id);
    }

    /**
     * Reads one product that was not deleted.
     *
     * @param id the product
     * @return the product, or empty
     */
    @Transactional(readOnly = true)
    public Optional<ApiProduct> product(UUID id) {
        return jdbc.query(PRODUCTS + " WHERE p.deleted_at IS NULL AND p.id = ?", PublicApiQueries::product, id).stream().findFirst();
    }

    /**
     * The stock of the products, summed from the ledger.
     *
     * @param productId one product, or {@code null} for every product the ledger knows (at most 500)
     * @return the stock
     */
    @Transactional(readOnly = true)
    public List<ApiStock> stock(UUID productId) {
        return stock.list(null).stream()
                .filter(row -> productId == null || row.productId().equals(productId))
                .map(row -> new ApiStock(row.productId(), row.name(), row.unit(), row.totalMilli(), row.inTransitMilli(),
                        row.byBranchMilli()))
                .toList();
    }

    /**
     * Lists the completed sales, by id, optionally within a time range.
     *
     * @param from  the first moment, included, or {@code null}
     * @param to    the last moment, excluded, or {@code null}
     * @param after the cursor of the previous page, or {@code null}
     * @param limit how many, from 1 to {@link #MAX_LIMIT}
     * @return the page, without lines or payments
     */
    @Transactional(readOnly = true)
    public Page<ApiSale> sales(Instant from, Instant to, UUID after, int limit) {
        int size = checkLimit(limit);
        if (from != null && to != null && !from.isBefore(to)) {
            throw new InvalidIntegrationRequestException("from must be before to");
        }
        List<ApiSale> rows = jdbc.query("""
                        SELECT id, folio, register_id, completed_at, subtotal_cents, tax_cents, total_cents FROM sale
                         WHERE (?::timestamptz IS NULL OR completed_at >= ?) AND (?::timestamptz IS NULL OR completed_at < ?)
                           AND (?::uuid IS NULL OR id > ?)
                         ORDER BY id LIMIT ?
                        """, (rs, row) -> sale(rs, List.of(), List.of()),
                timestamp(from), timestamp(from), timestamp(to), timestamp(to), after, after, size + 1);
        return page(rows, size, ApiSale::id);
    }

    /**
     * Reads one sale with its lines and payments.
     *
     * @param id the sale
     * @return the sale, or empty
     */
    @Transactional(readOnly = true)
    public Optional<ApiSale> sale(UUID id) {
        List<ApiSaleLine> lines = jdbc.query("""
                        SELECT product_id, product_name, unit, quantity_milli, unit_price_e4, line_total_cents
                          FROM sale_line WHERE sale_id = ? ORDER BY line_number
                        """, (rs, row) -> new ApiSaleLine(rs.getObject("product_id", UUID.class), rs.getString("product_name"),
                        rs.getString("unit"), rs.getLong("quantity_milli"), rs.getLong("unit_price_e4"), rs.getLong("line_total_cents")),
                id);
        List<ApiPayment> payments = jdbc.query("SELECT method, amount_cents FROM sale_payment WHERE sale_id = ? ORDER BY id",
                (rs, row) -> new ApiPayment(rs.getString("method"), rs.getLong("amount_cents")), id);
        return jdbc.query("""
                SELECT id, folio, register_id, completed_at, subtotal_cents, tax_cents, total_cents FROM sale WHERE id = ?
                """, (rs, row) -> sale(rs, lines, payments), id).stream().findFirst();
    }

    private static final String PRODUCTS = """
            SELECT p.id, p.name, p.status, p.unit, p.unit_price_e4, p.tax_factor, p.tax_rate_bp, p.updated_at,
                   coalesce((SELECT array_agg(c.code ORDER BY c.code) FROM product_code c
                              WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id), '{}') AS codes
              FROM product p
            """;

    private static int checkLimit(int limit) {
        if (limit < 1 || limit > MAX_LIMIT) {
            throw new InvalidIntegrationRequestException("limit must be from 1 to " + MAX_LIMIT);
        }
        return limit;
    }

    private static <T> Page<T> page(List<T> rows, int size, java.util.function.Function<T, UUID> id) {
        if (rows.size() <= size) {
            return new Page<>(rows, null);
        }
        List<T> items = new ArrayList<>(rows.subList(0, size));
        return new Page<>(items, id.apply(items.getLast()));
    }

    private static ApiProduct product(ResultSet rs, int row) throws SQLException {
        List<String> codes = java.util.Arrays.stream((Object[]) rs.getArray("codes").getArray()).map(String.class::cast).toList();
        return new ApiProduct(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("status"), rs.getString("unit"),
                rs.getLong("unit_price_e4"), rs.getString("tax_factor"), rs.getInt("tax_rate_bp"), codes,
                rs.getTimestamp("updated_at").toInstant());
    }

    private static ApiSale sale(ResultSet rs, List<ApiSaleLine> lines, List<ApiPayment> payments) throws SQLException {
        return new ApiSale(rs.getObject("id", UUID.class), rs.getLong("folio"), rs.getObject("register_id", UUID.class),
                rs.getTimestamp("completed_at").toInstant(), rs.getLong("subtotal_cents"), rs.getLong("tax_cents"),
                rs.getLong("total_cents"), lines, payments);
    }

    private static Timestamp timestamp(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
