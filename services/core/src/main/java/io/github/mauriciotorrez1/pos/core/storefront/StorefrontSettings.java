package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.CatalogProductNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.InvalidStorefrontException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.SlugTakenException;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * What the owner decides about the storefront of the current business (ADR 0155): its address, its name, whether it
 * is on, the safety margin of the web stock, and which products are public with their storefront fields. Every change
 * is audited and forgets the answers the public side kept.
 */
@Service
class StorefrontSettings {

    /** The most a margin or a threshold may be: a million units of the base unit, in thousandths. */
    static final long MAX_MILLI = 1_000_000_000L;
    /** The most products the owner's list shows at once. */
    static final int MAX_LISTED = 100;

    private static final Pattern SLUG = Pattern.compile("^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$");
    private static final Pattern IMAGE_URL = Pattern.compile("^https://[^\\s\"'<>]+$");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final PublicStorefront publicSide;

    StorefrontSettings(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, PublicStorefront publicSide) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.publicSide = publicSide;
    }

    /**
     * The settings of a storefront.
     *
     * @param slug the address of the storefront, or {@code null} while never chosen
     * @param displayName the name it shows, or {@code null} while never chosen
     * @param description a line about the business, or {@code null}
     * @param enabled whether visitors see it
     * @param safetyMarginMilli what the web keeps back of every product, in thousandths of its base unit
     * @param lowStockMilli at or below this much left after the margin, the web says "few left"
     */
    record Settings(String slug, String displayName, String description, boolean enabled, long safetyMarginMilli,
                    long lowStockMilli) {

        /** What a business that never set its storefront has: off, no margin, "few left" at 3 units. */
        static final Settings NONE = new Settings(null, null, null, false, 0, 3_000);
    }

    /**
     * A product of the catalog as the owner's storefront list shows it.
     *
     * @param id the product
     * @param name its name
     * @param unit its base unit
     * @param unitPriceE4 its price with VAT, in ten-thousandths
     * @param active whether the catalog has it active; an inactive product is never shown
     * @param published whether the owner published it
     * @param category its category in the storefront, or {@code null}
     * @param description the text of its page, or {@code null}
     * @param imageUrl the https address of its photo, or {@code null}
     * @param safetyMarginMilli its own margin, or {@code null} to use the storefront's
     */
    record ListedProduct(UUID id, String name, String unit, long unitPriceE4, boolean active, boolean published,
                         String category, String description, String imageUrl, Long safetyMarginMilli) {
    }

    /**
     * The storefront fields of a published product.
     *
     * @param category its category, or {@code null}
     * @param description the text of its page, or {@code null}
     * @param imageUrl the https address of its photo, or {@code null}
     * @param safetyMarginMilli its own margin, or {@code null} to use the storefront's
     */
    record Publication(String category, String description, String imageUrl, Long safetyMarginMilli) {
    }

    /**
     * Reads the settings of the current business.
     *
     * @return its settings, or {@link Settings#NONE} when it never set them
     */
    Settings read() {
        List<Settings> stored = transaction.execute(status -> jdbc.query("""
                SELECT slug, display_name, description, enabled, safety_margin_milli, low_stock_milli FROM storefront_setting
                """, (rs, row) -> new Settings(rs.getString("slug"), rs.getString("display_name"),
                rs.getString("description"), rs.getBoolean("enabled"), rs.getLong("safety_margin_milli"),
                rs.getLong("low_stock_milli"))));
        return stored == null || stored.isEmpty() ? Settings.NONE : stored.getFirst();
    }

    /**
     * Changes the settings of the current business and records who changed what.
     *
     * @param wanted the new settings
     * @param actorId the user who changes them
     * @return the settings now in force
     * @throws InvalidStorefrontException when a field is out of range
     * @throws SlugTakenException when another business has that address
     */
    Settings change(Settings wanted, UUID actorId) {
        Settings checked = validate(wanted);
        try {
            Settings result = transaction.execute(status -> {
                Settings previous = read();
                if (previous.equals(checked)) {
                    return checked;
                }
                jdbc.update("""
                        INSERT INTO storefront_setting (slug, display_name, description, enabled, safety_margin_milli,
                                                        low_stock_milli, updated_by)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT (tenant_id) DO UPDATE
                            SET slug = EXCLUDED.slug, display_name = EXCLUDED.display_name,
                                description = EXCLUDED.description, enabled = EXCLUDED.enabled,
                                safety_margin_milli = EXCLUDED.safety_margin_milli,
                                low_stock_milli = EXCLUDED.low_stock_milli,
                                updated_by = EXCLUDED.updated_by, updated_at = now()
                        """, checked.slug(), checked.displayName(), checked.description(), checked.enabled(),
                        checked.safetyMarginMilli(), checked.lowStockMilli(), actorId);
                UUID tenant = TenantContext.current().orElseThrow();
                auditLog.record(new AuditEntry(actorId, "storefront.settings.changed", "storefront_setting", tenant,
                        JSON.writeValueAsString(previous), JSON.writeValueAsString(checked)));
                return checked;
            });
            publicSide.forget();
            return result;
        } catch (DuplicateKeyException taken) {
            throw new SlugTakenException();
        }
    }

    /**
     * Lists the products of the catalog with whether each is published.
     *
     * @param query a part of the name; {@code null} or blank for every product
     * @param onlyPublished whether to list only the published ones
     * @return up to {@value #MAX_LISTED} products by name, removed ones left out
     */
    List<ListedProduct> products(String query, boolean onlyPublished) {
        String pattern = query == null || query.isBlank() ? null
                : "%" + query.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
        return transaction.execute(status -> jdbc.query("""
                SELECT p.id, p.name, p.unit, p.unit_price_e4, p.status, sp.product_id IS NOT NULL AS published,
                       sp.category, sp.description, sp.image_url, sp.safety_margin_milli
                  FROM product p
                  LEFT JOIN storefront_product sp ON sp.tenant_id = p.tenant_id AND sp.product_id = p.id
                 WHERE p.deleted_at IS NULL
                   AND (CAST(? AS text) IS NULL OR p.search_text LIKE catalog_search_key(CAST(? AS text)))
                   AND (NOT ? OR sp.product_id IS NOT NULL)
                 ORDER BY p.search_text, p.id
                 LIMIT ?
                """, (rs, row) -> {
            long margin = rs.getLong("safety_margin_milli");
            Long ownMargin = rs.wasNull() ? null : margin;
            return new ListedProduct(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("unit"),
                    rs.getLong("unit_price_e4"), "active".equals(rs.getString("status")), rs.getBoolean("published"),
                    rs.getString("category"), rs.getString("description"), rs.getString("image_url"), ownMargin);
        }, pattern, pattern, onlyPublished, MAX_LISTED));
    }

    /**
     * Publishes a product, or changes its storefront fields when it already is.
     *
     * @param productId the product of the catalog
     * @param wanted its storefront fields
     * @param actorId the user who publishes it
     * @return the fields now in force
     * @throws InvalidStorefrontException when a field is out of range
     * @throws CatalogProductNotFoundException when the catalog has no such product, or it was removed
     */
    Publication publish(UUID productId, Publication wanted, UUID actorId) {
        Publication checked = validate(wanted);
        Publication result = transaction.execute(status -> {
            Integer exists = jdbc.queryForObject("SELECT count(*) FROM product WHERE id = ? AND deleted_at IS NULL",
                    Integer.class, productId);
            if (exists == null || exists == 0) {
                throw new CatalogProductNotFoundException();
            }
            Optional<Publication> previous = publication(productId);
            if (previous.isPresent() && previous.get().equals(checked)) {
                return checked;
            }
            jdbc.update("""
                    INSERT INTO storefront_product (product_id, category, description, image_url, safety_margin_milli, updated_by)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT (tenant_id, product_id) DO UPDATE
                        SET category = EXCLUDED.category, description = EXCLUDED.description,
                            image_url = EXCLUDED.image_url, safety_margin_milli = EXCLUDED.safety_margin_milli,
                            updated_by = EXCLUDED.updated_by, updated_at = now()
                    """, productId, checked.category(), checked.description(), checked.imageUrl(),
                    checked.safetyMarginMilli(), actorId);
            auditLog.record(new AuditEntry(actorId, "storefront.product.published", "storefront_product", productId,
                    previous.map(JSON::writeValueAsString).orElse(null), JSON.writeValueAsString(checked)));
            return checked;
        });
        publicSide.forget();
        return result;
    }

    /**
     * Takes a product off the storefront. Unpublishing one that is not published changes nothing.
     *
     * @param productId the product
     * @param actorId the user who takes it off
     */
    void unpublish(UUID productId, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            Optional<Publication> previous = publication(productId);
            if (previous.isEmpty()) {
                return;
            }
            jdbc.update("DELETE FROM storefront_product WHERE product_id = ?", productId);
            auditLog.record(new AuditEntry(actorId, "storefront.product.unpublished", "storefront_product", productId,
                    JSON.writeValueAsString(previous.get()), null));
        });
        publicSide.forget();
    }

    private Optional<Publication> publication(UUID productId) {
        return jdbc.query("""
                SELECT category, description, image_url, safety_margin_milli FROM storefront_product WHERE product_id = ?
                """, (rs, row) -> {
            long margin = rs.getLong("safety_margin_milli");
            Long ownMargin = rs.wasNull() ? null : margin;
            return new Publication(rs.getString("category"), rs.getString("description"), rs.getString("image_url"),
                    ownMargin);
        }, productId).stream().findFirst();
    }

    /**
     * Checks and tidies the settings: the slug in lower case, texts without outer spaces, an empty description absent.
     *
     * @param wanted the settings as sent
     * @return the settings to store
     * @throws InvalidStorefrontException naming the first field out of range
     */
    static Settings validate(Settings wanted) {
        if (wanted == null) {
            throw new InvalidStorefrontException("settings");
        }
        String slug = wanted.slug() == null ? null : wanted.slug().strip().toLowerCase(Locale.ROOT);
        if (slug == null || !SLUG.matcher(slug).matches() || slug.contains("--")) {
            throw new InvalidStorefrontException("slug");
        }
        String name = wanted.displayName() == null ? "" : wanted.displayName().strip();
        if (name.isEmpty() || name.length() > 80) {
            throw new InvalidStorefrontException("displayName");
        }
        String description = emptyToNull(wanted.description());
        if (description != null && description.length() > 300) {
            throw new InvalidStorefrontException("description");
        }
        requireMilli(wanted.safetyMarginMilli(), "safetyMarginMilli");
        requireMilli(wanted.lowStockMilli(), "lowStockMilli");
        return new Settings(slug, name, description, wanted.enabled(), wanted.safetyMarginMilli(), wanted.lowStockMilli());
    }

    /**
     * Checks and tidies the storefront fields of a product.
     *
     * @param wanted the fields as sent
     * @return the fields to store
     * @throws InvalidStorefrontException naming the first field out of range
     */
    static Publication validate(Publication wanted) {
        if (wanted == null) {
            return new Publication(null, null, null, null);
        }
        String category = emptyToNull(wanted.category());
        if (category != null && category.length() > 60) {
            throw new InvalidStorefrontException("category");
        }
        String description = emptyToNull(wanted.description());
        if (description != null && description.length() > 1000) {
            throw new InvalidStorefrontException("description");
        }
        String imageUrl = emptyToNull(wanted.imageUrl());
        if (imageUrl != null && !isSafeImageUrl(imageUrl)) {
            throw new InvalidStorefrontException("imageUrl");
        }
        if (wanted.safetyMarginMilli() != null) {
            requireMilli(wanted.safetyMarginMilli(), "safetyMarginMilli");
        }
        return new Publication(category, description, imageUrl, wanted.safetyMarginMilli());
    }

    /**
     * Tells whether an image address is one the storefront may show: https, with a host, no user part and no
     * characters that could break out of an HTML attribute.
     *
     * @param url the address
     * @return whether it is safe to show
     */
    static boolean isSafeImageUrl(String url) {
        if (url.length() > 500 || !IMAGE_URL.matcher(url).matches()) {
            return false;
        }
        try {
            URI uri = new URI(url);
            return "https".equals(uri.getScheme()) && uri.getHost() != null && uri.getRawUserInfo() == null;
        } catch (URISyntaxException malformed) {
            return false;
        }
    }

    private static void requireMilli(long value, String field) {
        if (value < 0 || value > MAX_MILLI) {
            throw new InvalidStorefrontException(field);
        }
    }

    private static String emptyToNull(String text) {
        return text == null || text.isBlank() ? null : text.strip();
    }
}
