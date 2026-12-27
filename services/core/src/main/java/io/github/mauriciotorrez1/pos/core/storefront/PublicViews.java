package io.github.mauriciotorrez1.pos.core.storefront;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * What the public storefront shows (ADR 0155). This narrow read model is all that leaves the core without a session:
 * it has no cost, no code, no SAT key, no exact stock and no margin, and a test reads every answer to make sure.
 */
final class PublicViews {

    private PublicViews() {
    }

    /**
     * The front page of a storefront.
     *
     * @param slug the name of the storefront in its address
     * @param name the name the owner shows
     * @param description a line about the business, or {@code null}
     * @param categories the categories with at least one visible product, by name
     * @param productCount how many products are visible
     * @param updatedAt when the owner last changed the storefront
     */
    record Storefront(String slug, String name, String description, List<Category> categories, int productCount,
                      Instant updatedAt) {
    }

    /**
     * A category of a storefront.
     *
     * @param name what the owner called it
     * @param productCount how many visible products it has
     */
    record Category(String name, int productCount) {
    }

    /**
     * A product as the storefront shows it.
     *
     * @param id the product, the same id an order will carry (F3-03)
     * @param name its name
     * @param unit its base unit: {@code piece}, {@code meter}, {@code kilogram} or {@code liter}
     * @param unitPriceE4 its price with VAT per base unit, in ten-thousandths of a peso (ADR 0011)
     * @param category its category in the storefront, or {@code null}
     * @param imageUrl an https address of its photo, or {@code null}
     * @param description the text of its page; only on the product page, {@code null} in a list
     * @param availability {@code in_stock}, {@code low_stock} or {@code out_of_stock} (F3-02)
     * @param updatedAt when the product or its publication last changed
     */
    @JsonInclude(JsonInclude.Include.ALWAYS)
    record Product(UUID id, String name, String unit, long unitPriceE4, String category, String imageUrl,
                   String description, String availability, Instant updatedAt) {
    }

    /**
     * A page of products.
     *
     * @param items the products of the page, by name
     * @param page the page, from 1
     * @param pageSize how many products a page has at most
     * @param totalItems how many products match
     */
    record ProductPage(List<Product> items, int page, int pageSize, int totalItems) {
    }

    /**
     * A product in the sitemap of a storefront.
     *
     * @param id the product
     * @param updatedAt when it last changed
     */
    record SitemapEntry(UUID id, Instant updatedAt) {
    }

    /**
     * A storefront that is turned on, for the sitemap of the whole site.
     *
     * @param slug the name of the storefront in its address
     * @param updatedAt when the owner last changed it
     */
    record DirectoryEntry(String slug, Instant updatedAt) {
    }
}
