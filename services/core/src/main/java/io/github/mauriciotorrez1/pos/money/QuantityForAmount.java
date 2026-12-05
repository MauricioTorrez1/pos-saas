package io.github.mauriciotorrez1.pos.money;

import java.util.Objects;

/**
 * Works out how much of a product a customer gets for an amount of money, such as $10.00 of oakum (E1-64, ADR 0086).
 *
 * <p>The register does the same calculation in TypeScript, and the cases in packages/contracts keep both equal.
 */
public final class QuantityForAmount {

    /** Ten-thousandths of a peso times thousandths of a unit, per cent. */
    private static final long SCALE_PER_CENT = 100_000L;

    /** Just below half a cent: the line amount rounds half up, so this much more still rounds down. */
    private static final long BELOW_HALF_CENT = SCALE_PER_CENT / 2 - 1;

    private static final long MILLI_PER_PIECE = 1_000L;

    private QuantityForAmount() {}

    /**
     * Returns the largest quantity, in thousandths of the unit (whole pieces for {@link Unit#PIECE}), whose line
     * amount from {@link LineAmount#of} does not pass the amount. The customer is never charged more than they asked.
     *
     * @param amount what the customer wants to spend
     * @param unitPrice the price the line is charged at, a special price if there is one
     * @param unit the unit of the product
     * @return the quantity to sell
     * @throws MoneyException with {@code ZERO_PRICE}, {@code AMOUNT_TOO_SMALL}, or {@code OVERFLOW}
     */
    public static Quantity of(Money amount, UnitPrice unitPrice, Unit unit) {
        Objects.requireNonNull(amount, "amount");
        Objects.requireNonNull(unitPrice, "unitPrice");
        Objects.requireNonNull(unit, "unit");
        if (unitPrice.e4() == 0) {
            throw new MoneyException(
                    MoneyErrorCode.ZERO_PRICE, "A product with no price has no quantity for an amount");
        }
        long largestProduct = largestProduct(amount);
        long milli = largestProduct / unitPrice.e4();
        if (unit == Unit.PIECE) {
            milli -= milli % MILLI_PER_PIECE;
        }
        if (milli == 0) {
            throw new MoneyException(
                    MoneyErrorCode.AMOUNT_TOO_SMALL,
                    "%d cents does not reach the smallest quantity of %s".formatted(amount.cents(), unit.code()));
        }
        return new Quantity(milli, unit);
    }

    private static long largestProduct(Money amount) {
        try {
            return Math.addExact(Math.multiplyExact(amount.cents(), SCALE_PER_CENT), BELOW_HALF_CENT);
        } catch (ArithmeticException e) {
            throw new MoneyException(
                    MoneyErrorCode.OVERFLOW, "%d cents exceeds the supported range".formatted(amount.cents()), e);
        }
    }
}
