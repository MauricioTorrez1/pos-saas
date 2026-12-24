package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.util.Objects;

/**
 * A line of a sale as the evaluator reads it.
 *
 * @param lineId       the id of the line
 * @param productId    the id of the product, lower case
 * @param categoryCode the category from the catalog, or {@code null} so no rule of categories applies
 * @param brand        the brand from the catalog, or {@code null} so no rule of brands applies
 * @param unitPrice    the price before promotions (ADR 0011)
 * @param quantity     what was sold, already checked by {@link Quantity}
 */
public record PromotionLine(String lineId, String productId, String categoryCode, String brand, UnitPrice unitPrice,
        Quantity quantity) {

    /** Checks that the mandatory parts are present. */
    public PromotionLine {
        Objects.requireNonNull(lineId, "lineId");
        Objects.requireNonNull(productId, "productId");
        Objects.requireNonNull(unitPrice, "unitPrice");
        Objects.requireNonNull(quantity, "quantity");
    }
}
