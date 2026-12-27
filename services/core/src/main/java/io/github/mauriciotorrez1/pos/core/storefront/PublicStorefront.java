package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.branches.BranchStock;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.PublishedProductNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.StorefrontNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.TooManyRequestsException;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The public storefront of a business (F3-01, F3-02, ADR 0155). The pages have no session, so the business is found by
 * the slug of its storefront in a transaction that sees only that storefront, and only if it is turned on (policy
 * {@code storefront_setting_public_lookup}); its products are then read pinned to that business, under the usual
 * row-level security. Every query names the columns it shows, so the cost, the codes and the SAT keys never leave.
 *
 * <p>Answers are kept for a few seconds and the queries that reach the database are limited, in total and per
 * storefront, so a flood of requests cannot take the core down.
 */
@Service
class PublicStorefront {

    /** How many products a page lists. */
    static final int PAGE_SIZE = 24;
    /** The last page a visitor may ask for: deep pages are for robots, and the sitemap already lists everything. */
    static final int MAX_PAGE = 100;
    /** The most products the sitemap of one storefront lists. */
    static final int MAX_SITEMAP_ENTRIES = 5_000;
    /** The most storefronts the sitemap of the whole site lists. */
    static final int MAX_DIRECTORY_ENTRIES = 1_000;

    private static final Pattern SLUG = Pattern.compile("^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$");
    private static final int MAX_QUERY_LENGTH = 80;
    private static final String ALL = "all";
    /** Which products a visitor may see: published, active, not removed and with a price. */
    static final String VISIBLE = """
            FROM storefront_product sp
            JOIN product p ON p.tenant_id = sp.tenant_id AND p.id = sp.product_id
            WHERE p.deleted_at IS NULL AND p.status = 'active' AND p.unit_price_e4 > 0
            """;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final BranchStock stock;
    private final StockReservations reservations;
    private final Clock clock;
    private final AttemptLimiter total;
    private final AttemptLimiter perStorefront;
    private final ShortLivedCache<Object> cache;

    PublicStorefront(JdbcTemplate jdbc, TransactionTemplate transaction, BranchStock stock,
            StockReservations reservations, Clock clock,
            @Value("${storefront.queries-per-minute:600}") int queriesPerMinute,
            @Value("${storefront.queries-per-minute-per-storefront:300}") int queriesPerStorefront) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.stock = stock;
        this.reservations = reservations;
        this.clock = clock;
        this.total = new AttemptLimiter(queriesPerMinute, Duration.ofMinutes(1), clock);
        this.perStorefront = new AttemptLimiter(queriesPerStorefront, Duration.ofMinutes(1), clock);
        this.cache = new ShortLivedCache<>(Duration.ofSeconds(30), 2_000, clock);
    }

    /** The settings of a storefront that the public side needs; never shown as they are. */
    record Opened(UUID tenantId, String slug, String name, String description, long safetyMarginMilli,
                          long lowStockMilli, Instant updatedAt) {
    }

    /** A visible product before its stock state is decided. */
    private record Row(UUID id, String name, String unit, long unitPriceE4, String category, String imageUrl,
                       String description, Long safetyMarginMilli, Instant updatedAt) {
    }

    /**
     * The front page of a storefront.
     *
     * @param slug the name of the storefront in its address
     * @return its name, description and categories
     * @throws StorefrontNotFoundException when no storefront is turned on under that slug
     */
    PublicViews.Storefront storefront(String slug) {
        return cached(slug, "front", () -> {
            Opened opened = open(slug);
            return TenantContext.callAs(opened.tenantId(), () -> transaction.execute(status -> {
                List<PublicViews.Category> categories = jdbc.query("""
                        SELECT sp.category, count(*) AS products %s AND sp.category IS NOT NULL
                         GROUP BY sp.category ORDER BY lower(sp.category), sp.category
                        """.formatted(VISIBLE), (rs, row) -> new PublicViews.Category(rs.getString("category"),
                        rs.getInt("products")));
                Integer count = jdbc.queryForObject("SELECT count(*) " + VISIBLE, Integer.class);
                return new PublicViews.Storefront(opened.slug(), opened.name(), opened.description(), categories,
                        count == null ? 0 : count, opened.updatedAt());
            }));
        });
    }

    /**
     * A page of the visible products of a storefront, by name.
     *
     * @param slug the name of the storefront in its address
     * @param query a part of the name, accents and case ignored; {@code null} or blank for every product
     * @param category only this category; {@code null} or blank for all
     * @param page the page, from 1 to {@value #MAX_PAGE}
     * @return the products of the page and how many match
     * @throws StorefrontNotFoundException when no storefront is turned on under that slug
     */
    PublicViews.ProductPage products(String slug, String query, String category, int page) {
        String search = blankToNull(query);
        String only = blankToNull(category);
        int wanted = Math.clamp(page, 1, MAX_PAGE);
        if (search != null && search.length() > MAX_QUERY_LENGTH) {
            search = search.substring(0, MAX_QUERY_LENGTH);
        }
        String key = "products|" + wanted + "|" + (search == null ? "" : search) + "|" + (only == null ? "" : only);
        String finalSearch = search;
        return cached(slug, key, () -> {
            Opened opened = open(slug);
            return TenantContext.callAs(opened.tenantId(), () -> transaction.execute(status -> {
                String pattern = finalSearch == null ? null : "%" + escapeLike(finalSearch) + "%";
                String filter = """
                         AND (CAST(? AS text) IS NULL OR p.search_text LIKE catalog_search_key(CAST(? AS text)))
                         AND (CAST(? AS text) IS NULL OR sp.category = CAST(? AS text))
                        """;
                Integer matching = jdbc.queryForObject("SELECT count(*) " + VISIBLE + filter, Integer.class,
                        pattern, pattern, only, only);
                List<Row> rows = jdbc.query("SELECT " + COLUMNS + VISIBLE + filter
                                + " ORDER BY p.search_text, p.id LIMIT ? OFFSET ?",
                        (rs, row) -> row(rs, false), pattern, pattern, only, only, PAGE_SIZE, (wanted - 1) * PAGE_SIZE);
                return new PublicViews.ProductPage(withAvailability(rows, opened), wanted, PAGE_SIZE,
                        matching == null ? 0 : matching);
            }));
        });
    }

    /**
     * One visible product of a storefront, with the text of its page.
     *
     * @param slug the name of the storefront in its address
     * @param productId the product
     * @return the product
     * @throws StorefrontNotFoundException when no storefront is turned on under that slug
     * @throws PublishedProductNotFoundException when the storefront does not show that product
     */
    PublicViews.Product product(String slug, UUID productId) {
        return cached(slug, "product|" + productId, () -> {
            Opened opened = open(slug);
            return TenantContext.callAs(opened.tenantId(), () -> transaction.execute(status -> {
                List<Row> rows = jdbc.query("SELECT " + COLUMNS + VISIBLE + " AND p.id = ?",
                        (rs, row) -> row(rs, true), productId);
                if (rows.isEmpty()) {
                    throw new PublishedProductNotFoundException();
                }
                return withAvailability(rows, opened).getFirst();
            }));
        });
    }

    /**
     * The visible products of a storefront for its sitemap.
     *
     * @param slug the name of the storefront in its address
     * @return up to {@value #MAX_SITEMAP_ENTRIES} products and when each last changed
     * @throws StorefrontNotFoundException when no storefront is turned on under that slug
     */
    List<PublicViews.SitemapEntry> sitemap(String slug) {
        return cached(slug, "sitemap", () -> {
            Opened opened = open(slug);
            return TenantContext.callAs(opened.tenantId(), () -> transaction.execute(status -> jdbc.query("""
                    SELECT p.id, greatest(p.updated_at, sp.updated_at) AS updated_at %s
                     ORDER BY p.id LIMIT %d
                    """.formatted(VISIBLE, MAX_SITEMAP_ENTRIES), (rs, row) -> new PublicViews.SitemapEntry(
                    rs.getObject("id", UUID.class), rs.getTimestamp("updated_at").toInstant()))));
        });
    }

    /**
     * The storefronts that are turned on, for the sitemap of the whole site.
     *
     * @return up to {@value #MAX_DIRECTORY_ENTRIES} storefronts by slug
     */
    List<PublicViews.DirectoryEntry> directory() {
        return cached(ALL, "directory", () -> {
            requireNoBusiness();
            return transaction.execute(status -> {
                jdbc.queryForObject("SELECT set_config('app.storefront_directory', 'on', true)", String.class);
                return jdbc.query("SELECT slug, updated_at FROM storefront_setting ORDER BY slug LIMIT "
                        + MAX_DIRECTORY_ENTRIES, (rs, row) -> new PublicViews.DirectoryEntry(rs.getString("slug"),
                        rs.getTimestamp("updated_at").toInstant()));
            });
        });
    }

    /**
     * How a storefront takes orders, shown before checking out (F3-03, ADR 0162).
     *
     * @param slug the name of the storefront in its address
     * @return pickup, delivery with its fee and area, and how long an order holds its stock
     * @throws StorefrontNotFoundException when no storefront is turned on under that slug
     */
    OrderViews.Checkout checkout(String slug) {
        return cached(slug, "checkout", () -> {
            Opened opened = open(slug);
            return TenantContext.callAs(opened.tenantId(), () -> transaction.execute(status -> jdbc.queryForObject("""
                    SELECT pickup_enabled, delivery_enabled, delivery_fee_cents, delivery_area, reservation_minutes
                      FROM storefront_setting
                    """, (rs, row) -> new OrderViews.Checkout(rs.getBoolean("pickup_enabled"),
                    rs.getBoolean("delivery_enabled"), rs.getLong("delivery_fee_cents"), rs.getString("delivery_area"),
                    rs.getInt("reservation_minutes")))));
        });
    }

    /** Forgets every kept answer, so a change of the owner shows at once on this instance. */
    void forget() {
        cache.clear();
    }

    private static final String COLUMNS = """
            p.id, p.name, p.unit, p.unit_price_e4, sp.category, sp.image_url, sp.description,
            sp.safety_margin_milli, greatest(p.updated_at, sp.updated_at) AS updated_at
            """;

    private static Row row(ResultSet rs, boolean withDescription) throws SQLException {
        long margin = rs.getLong("safety_margin_milli");
        // wasNull speaks of the last column read, so it is asked right away.
        Long ownMargin = rs.wasNull() ? null : margin;
        return new Row(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("unit"),
                rs.getLong("unit_price_e4"), rs.getString("category"), rs.getString("image_url"),
                withDescription ? rs.getString("description") : null, ownMargin,
                rs.getTimestamp("updated_at").toInstant());
    }

    /**
     * Must run pinned to the storefront's business, inside its transaction. What active web orders hold is not on
     * offer (F3-04, ADR 0162).
     */
    private List<PublicViews.Product> withAvailability(List<Row> rows, Opened opened) {
        List<UUID> ids = rows.stream().map(Row::id).toList();
        Map<UUID, Long> onHand = stock.onHandMilli(ids);
        Map<UUID, Long> reserved = reservations.activeMilli(ids, clock.instant());
        List<PublicViews.Product> products = new ArrayList<>(rows.size());
        for (Row row : rows) {
            long margin = row.safetyMarginMilli() == null ? opened.safetyMarginMilli() : row.safetyMarginMilli();
            long free = Math.subtractExact(onHand.getOrDefault(row.id(), 0L), reserved.getOrDefault(row.id(), 0L));
            WebAvailability availability = WebAvailability.of(free, margin,
                    opened.lowStockMilli());
            products.add(new PublicViews.Product(row.id(), row.name(), row.unit(), row.unitPriceE4(), row.category(),
                    row.imageUrl(), row.description(), availability.code(), row.updatedAt()));
        }
        return List.copyOf(products);
    }

    /**
     * Finds the storefront of a slug among every business, without a business pinned.
     *
     * @throws StorefrontNotFoundException when the slug is malformed, unknown or its storefront is off
     */
    Opened open(String slug) {
        if (slug == null || !SLUG.matcher(slug).matches()) {
            throw new StorefrontNotFoundException();
        }
        requireNoBusiness();
        List<Opened> found = transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.storefront_slug', ?, true)", String.class, slug);
            return jdbc.query("""
                    SELECT tenant_id, slug, display_name, description, safety_margin_milli, low_stock_milli, updated_at
                      FROM storefront_setting WHERE slug = ?
                    """, (rs, row) -> new Opened(rs.getObject("tenant_id", UUID.class), rs.getString("slug"),
                    rs.getString("display_name"), rs.getString("description"), rs.getLong("safety_margin_milli"),
                    rs.getLong("low_stock_milli"), rs.getTimestamp("updated_at").toInstant()), slug);
        });
        if (found == null || found.size() != 1) {
            throw new StorefrontNotFoundException();
        }
        return found.getFirst();
    }

    static void requireNoBusiness() {
        if (TenantContext.current().isPresent()) {
            throw new IllegalStateException("The public storefront must find a slug without a business pinned");
        }
    }

    /**
     * Serves a kept answer, or counts one query against the limits and computes it with no business
     * pinned, because the slug alone decides which business answers.
     */
    @SuppressWarnings("unchecked")
    private <T> T cached(String slug, String what, java.util.function.Supplier<T> compute) {
        return (T) cache.get(slug + "|" + what, () -> {
            if (!total.tryAcquire(ALL) || !perStorefront.tryAcquire(String.valueOf(slug))) {
                throw new TooManyRequestsException();
            }
            return TenantContext.callWithout(compute);
        });
    }

    private static String blankToNull(String text) {
        return text == null || text.isBlank() ? null : text.strip();
    }

    private static String escapeLike(String text) {
        return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
