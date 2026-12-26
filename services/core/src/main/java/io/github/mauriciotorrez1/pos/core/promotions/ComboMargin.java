package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.money.LineAmount;
import io.github.mauriciotorrez1.pos.money.LineTotals;
import io.github.mauriciotorrez1.pos.money.Money;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.math.BigInteger;
import java.util.List;
import java.util.Objects;
import java.util.OptionalLong;

/**
 * The margin of a combo at a price, worked out exactly as the register will charge it (F5-08, ADR 0147): the combo
 * price includes VAT like every price of the catalog (ADR 0023), its discount is spread over the lines by largest
 * remainder (ADR 0144), the VAT is split out of each line once, and the margin is measured on what is left before VAT
 * against the current unit cost (ADR 0134). Everything is integer cents; no step uses floating point.
 */
public final class ComboMargin {

    private static final long BASIS_POINTS = 10_000;
    /** Thousandths of a unit times millionths of a peso, down to cents. */
    private static final BigInteger COST_TO_CENTS = BigInteger.valueOf(10_000_000);

    private final List<Part> parts;
    private final List<Long> regularLines;
    private final long regularCents;
    private final Long costCents;

    /**
     * One product of the combo with what the catalog says of it today.
     *
     * @param productId  the product
     * @param unitPrice  its price, VAT included (ADR 0011)
     * @param quantity   how much of it one combo takes
     * @param taxRate    its VAT
     * @param unitCostE6 the cost of one base unit before VAT in millionths of a peso, or {@code null} when unknown
     */
    public record Part(String productId, UnitPrice unitPrice, Quantity quantity, TaxRate taxRate, Long unitCostE6) {

        /** Checks that the mandatory parts are present. */
        public Part {
            Objects.requireNonNull(productId, "productId");
            Objects.requireNonNull(unitPrice, "unitPrice");
            Objects.requireNonNull(quantity, "quantity");
            Objects.requireNonNull(taxRate, "taxRate");
        }
    }

    /**
     * Prepares the combo.
     *
     * @param parts its products, in the order the register would ring them up
     */
    public ComboMargin(List<Part> parts) {
        this.parts = List.copyOf(parts);
        this.regularLines = this.parts.stream().map(part -> LineAmount.of(part.unitPrice(), part.quantity()).cents()).toList();
        this.regularCents = regularLines.stream().mapToLong(Long::longValue).reduce(0, Math::addExact);
        this.costCents = costOf(this.parts);
    }

    /** @return what the products cost bought apart, VAT included */
    public long regularCents() {
        return regularCents;
    }

    /** @return the cost before VAT of one combo, or empty when any product has no known cost (never zero, ADR 0110) */
    public OptionalLong costCents() {
        return costCents == null ? OptionalLong.empty() : OptionalLong.of(costCents);
    }

    /** @return the products without a known cost, in order */
    public List<String> productsWithoutCost() {
        return parts.stream().filter(part -> part.unitCostE6() == null).map(Part::productId).toList();
    }

    /**
     * Works out what the business keeps before VAT when it sells one combo at a price.
     *
     * @param bundlePriceCents the combo price, VAT included, between 0 and the regular price
     * @return the sum of the lines before VAT
     * @throws IllegalArgumentException when the price is negative or above the regular price
     */
    public long netCents(long bundlePriceCents) {
        if (bundlePriceCents < 0 || bundlePriceCents > regularCents) {
            throw new IllegalArgumentException("a combo price is between 0 and the regular price");
        }
        List<Long> shares = DiscountDistribution.distribute(regularCents - bundlePriceCents, regularLines);
        long net = 0;
        for (int index = 0; index < parts.size(); index++) {
            Money line = new Money(regularLines.get(index) - shares.get(index));
            net = Math.addExact(net, LineTotals.fromTaxIncluded(line, parts.get(index).taxRate()).subtotal().cents());
        }
        return net;
    }

    /**
     * The margin of a price, rounded half away from zero like the analytics service.
     *
     * @param bundlePriceCents the combo price, VAT included
     * @return the margin in basis points (negative below cost), or empty when a cost is unknown or nothing is left
     */
    public OptionalLong marginBasisPoints(long bundlePriceCents) {
        long net = netCents(bundlePriceCents);
        if (costCents == null || net <= 0) {
            return OptionalLong.empty();
        }
        long difference = net - costCents;
        long rounded = (Math.abs(difference) * BASIS_POINTS * 2 + net) / (net * 2);
        return OptionalLong.of(difference < 0 ? -rounded : rounded);
    }

    /**
     * Tells whether a price keeps the minimum margin: what is left before VAT reaches cost / (1 − minimum), rounded up
     * to the cent, the same limit the analytics service uses, so the exact limit passes and a cent less does not.
     *
     * @param bundlePriceCents the combo price, VAT included
     * @param minMarginBp      the owner's minimum margin
     * @return {@code false} as well when a cost is unknown
     */
    public boolean keepsMargin(long bundlePriceCents, int minMarginBp) {
        if (costCents == null) {
            return false;
        }
        return netCents(bundlePriceCents) >= minimumNetCents(minMarginBp);
    }

    /**
     * The lowest combo price, VAT included, that keeps the minimum margin and is still below the regular price.
     *
     * @param minMarginBp the owner's minimum margin
     * @return the price, or empty when a cost is unknown or no discount keeps the margin
     */
    public OptionalLong lowestPriceCents(int minMarginBp) {
        if (costCents == null || regularCents == 0 || !keepsMargin(regularCents - 1, minMarginBp)) {
            return OptionalLong.empty();
        }
        long low = 0;
        long high = regularCents - 1;
        while (low < high) {
            long middle = low + (high - low) / 2;
            if (keepsMargin(middle, minMarginBp)) {
                high = middle;
            } else {
                low = middle + 1;
            }
        }
        return OptionalLong.of(low);
    }

    /**
     * A price to start from: halfway between the lowest allowed and the regular price, down to a whole peso, never
     * below the lowest allowed price nor at the regular price.
     *
     * @param minMarginBp the owner's minimum margin
     * @return the price, or empty when no discount keeps the margin
     */
    public OptionalLong suggestedPriceCents(int minMarginBp) {
        OptionalLong lowest = lowestPriceCents(minMarginBp);
        if (lowest.isEmpty()) {
            return lowest;
        }
        long halfway = lowest.getAsLong() + (regularCents - lowest.getAsLong()) / 2;
        long wholePeso = halfway - halfway % 100;
        boolean usable = wholePeso >= lowest.getAsLong() && wholePeso < regularCents && keepsMargin(wholePeso, minMarginBp);
        return OptionalLong.of(usable ? wholePeso : lowest.getAsLong());
    }

    private long minimumNetCents(int minMarginBp) {
        long divisor = BASIS_POINTS - minMarginBp;
        return Math.ceilDiv(Math.multiplyExact(costCents, BASIS_POINTS), divisor);
    }

    /** Each product's cost rounded half up to the cent, then added: the same order the analytics service uses. */
    private static Long costOf(List<Part> parts) {
        long total = 0;
        for (Part part : parts) {
            if (part.unitCostE6() == null) {
                return null;
            }
            BigInteger value = BigInteger.valueOf(part.quantity().milli()).multiply(BigInteger.valueOf(part.unitCostE6()));
            total = Math.addExact(total, value.add(COST_TO_CENTS.shiftRight(1)).divide(COST_TO_CENTS).longValueExact());
        }
        return total;
    }
}
