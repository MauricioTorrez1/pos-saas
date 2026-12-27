package io.github.mauriciotorrez1.pos.core.branches;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The stock of every product in each branch and in the whole business (F4-05, ADR 0151), summed from the immutable
 * ledger. A movement belongs to the branch of the register that sent its operation; a receipt keeps its branch, and one
 * without a branch, like every record without a register, counts in the main branch. A transfer leaves its source when
 * it is sent and enters its destination when it is received; until then it is in transit.
 */
@Service
public class BranchStock {

    /** The most products one answer lists. */
    public static final int MAX_ROWS = 500;

    /**
     * The ledger with the branch of each movement. It reads the same tables as the valuation (ADR 0049) plus the
     * transfers; nothing here is stored, so it can never drift from the ledger.
     */
    static final String BRANCH_LEDGER = """
            SELECT coalesce(sr.branch_id, main_branch_id()) AS branch_id, sr.product_id, sr.quantity_milli
              FROM stock_receipt sr
            UNION ALL
            SELECT r.branch_id, l.product_id, -l.quantity_milli
              FROM sale_line l
              JOIN sale s ON s.tenant_id = l.tenant_id AND s.id = l.sale_id
              JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
            UNION ALL
            SELECT coalesce(r.branch_id, main_branch_id()), l.product_id, rl.quantity_milli
              FROM sale_return_line rl
              JOIN sale_line l ON l.tenant_id = rl.tenant_id AND l.id = rl.sale_line_id
              JOIN sale_return h ON h.tenant_id = rl.tenant_id AND h.id = rl.return_id
              LEFT JOIN sync_operation o ON o.tenant_id = h.tenant_id AND o.op_id = h.op_id
              LEFT JOIN register r ON r.tenant_id = o.tenant_id AND r.id = o.register_id
            UNION ALL
            SELECT coalesce(r.branch_id, main_branch_id()), m.product_id, m.quantity_milli
              FROM stock_movement m
              LEFT JOIN sync_operation o ON o.tenant_id = m.tenant_id AND o.op_id = m.op_id
              LEFT JOIN register r ON r.tenant_id = o.tenant_id AND r.id = o.register_id
            UNION ALL
            SELECT t.source_branch_id, tl.product_id, -tl.quantity_milli
              FROM stock_transfer_line tl
              JOIN stock_transfer t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
            UNION ALL
            SELECT t.destination_branch_id, tl.product_id, rl.received_milli
              FROM stock_transfer_receipt_line rl
              JOIN stock_transfer_line tl ON tl.tenant_id = rl.tenant_id AND tl.id = rl.line_id
              JOIN stock_transfer t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
            """;

    private static final String IN_TRANSIT = """
            SELECT tl.product_id, tl.quantity_milli
              FROM stock_transfer_line tl
             WHERE NOT EXISTS (SELECT 1 FROM stock_transfer_receipt r WHERE r.tenant_id = tl.tenant_id AND r.transfer_id = tl.transfer_id)
            """;

    private final JdbcTemplate jdbc;

    BranchStock(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * The stock of one product.
     *
     * @param productId      the product
     * @param name           its name in the catalog, or {@code null} if the catalog does not have it
     * @param unit           its base unit, or {@code null}
     * @param byBranchMilli  its stock in each branch, in thousandths; a branch where it never moved is absent
     * @param inTransitMilli what is on its way between two branches
     * @param totalMilli     the stock of the business: every branch plus what is in transit
     */
    public record ProductStock(UUID productId, String name, String unit, Map<UUID, Long> byBranchMilli, long inTransitMilli,
                               long totalMilli) {
    }

    /**
     * Lists the stock of the products that have moved, by name, optionally only those whose name contains a text.
     *
     * @param query a part of the name, case ignored; {@code null} or blank for every product
     * @return up to {@link #MAX_ROWS} products
     */
    @Transactional(readOnly = true)
    public List<ProductStock> list(String query) {
        String pattern = query == null || query.isBlank() ? null : "%" + escapeLike(query.strip()) + "%";
        Map<UUID, Map<UUID, Long>> byProduct = new LinkedHashMap<>();
        Map<UUID, Long> inTransit = new LinkedHashMap<>();
        Map<UUID, String[]> names = new LinkedHashMap<>();
        jdbc.query("""
                WITH ledger AS (%s), transit AS (%s),
                products AS (
                    SELECT DISTINCT product_id FROM ledger
                    UNION SELECT product_id FROM transit
                ),
                listed AS (
                    SELECT p.product_id, c.name, c.unit
                      FROM products p LEFT JOIN product c ON c.id = p.product_id
                     WHERE CAST(? AS text) IS NULL OR c.name ILIKE CAST(? AS text)
                     ORDER BY c.name NULLS LAST, p.product_id
                     LIMIT %d
                )
                SELECT x.product_id, x.name, x.unit, 'branch' AS part, l.branch_id, coalesce(sum(l.quantity_milli), 0) AS quantity
                  FROM listed x JOIN ledger l ON l.product_id = x.product_id
                 GROUP BY x.product_id, x.name, x.unit, l.branch_id
                UNION ALL
                SELECT x.product_id, x.name, x.unit, 'transit', NULL, sum(t.quantity_milli)
                  FROM listed x JOIN transit t ON t.product_id = x.product_id
                 GROUP BY x.product_id, x.name, x.unit
                UNION ALL
                SELECT x.product_id, x.name, x.unit, 'none', NULL, 0 FROM listed x
                """.formatted(BRANCH_LEDGER, IN_TRANSIT, MAX_ROWS), rs -> {
            UUID product = rs.getObject("product_id", UUID.class);
            names.putIfAbsent(product, new String[] {rs.getString("name"), rs.getString("unit")});
            Map<UUID, Long> branches = byProduct.computeIfAbsent(product, key -> new LinkedHashMap<>());
            switch (rs.getString("part")) {
                case "branch" -> branches.merge(rs.getObject("branch_id", UUID.class), rs.getLong("quantity"), Math::addExact);
                case "transit" -> inTransit.merge(product, rs.getLong("quantity"), Math::addExact);
                default -> {
                    // Only lists the product, so one without movements in any branch still shows.
                }
            }
        }, pattern, pattern);
        List<ProductStock> rows = new ArrayList<>();
        byProduct.forEach((product, branches) -> {
            long transit = inTransit.getOrDefault(product, 0L);
            long total = Math.addExact(branches.values().stream().mapToLong(Long::longValue).reduce(0L, Math::addExact), transit);
            String[] name = names.get(product);
            rows.add(new ProductStock(product, name[0], name[1], Map.copyOf(branches), transit, total));
        });
        rows.sort((a, b) -> compareNames(a.name(), b.name()));
        return List.copyOf(rows);
    }

    /**
     * The stock on hand of some products in the whole business: every branch, without what is in transit between two
     * of them, because nobody can sell a piece that is on a truck. The public storefront reads it (F3-02, ADR 0155).
     * Joins the caller's transaction, so it sees the business pinned there.
     *
     * @param productIds the products, at most {@link #MAX_ROWS}
     * @return the stock of each product in thousandths of its base unit; a product that never moved is 0
     */
    public Map<UUID, Long> onHandMilli(List<UUID> productIds) {
        if (productIds.size() > MAX_ROWS) {
            throw new IllegalArgumentException("At most " + MAX_ROWS + " products at a time");
        }
        Map<UUID, Long> stock = new LinkedHashMap<>();
        productIds.forEach(product -> stock.put(product, 0L));
        if (productIds.isEmpty()) {
            return stock;
        }
        jdbc.query("""
                WITH ledger AS (%s)
                SELECT product_id, coalesce(sum(quantity_milli), 0) AS quantity
                  FROM ledger WHERE product_id = ANY (CAST(string_to_array(?, ',') AS uuid[])) GROUP BY product_id
                """.formatted(BRANCH_LEDGER), rs -> {
            stock.put(rs.getObject("product_id", UUID.class), rs.getLong("quantity"));
        }, String.join(",", productIds.stream().map(UUID::toString).toList()));
        return stock;
    }

    private static int compareNames(String a, String b) {
        if (a == null || b == null) {
            return a == null ? (b == null ? 0 : 1) : -1;
        }
        return a.compareToIgnoreCase(b);
    }

    private static String escapeLike(String text) {
        return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
