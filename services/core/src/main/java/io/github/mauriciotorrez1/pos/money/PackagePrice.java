package io.github.mauriciotorrez1.pos.money;

import java.util.Objects;

/**
 * Turns the price of a whole package into the price per base unit that its line is charged at (E1-71, ADR 0103): a
 * package of 100 screws at $45.00 sells each screw at $0.45.
 *
 * <p>The register does the same calculation in TypeScript, and the cases in packages/contracts keep both equal. The
 * line of a package is still quantity × unit price, so the inventory and the returns stay in the base unit.
 */
public final class PackagePrice {

    /** Ten-thousandths of a peso times thousandths of a unit, per cent. */
    private static final long SCALE_PER_CENT = 100_000L;

    private PackagePrice() {}

    /**
     * Returns {@code round_half_up(packagePrice × 100000 / units)}, the price per base unit of a package.
     *
     * @param packagePrice what one package costs, VAT included
     * @param unitsPerPackage what one package holds, in the base unit
     * @return the price per base unit
     * @throws MoneyException with {@code EMPTY_PACKAGE} when the package holds nothing, or {@code OVERFLOW}
     */
    public static UnitPrice unitPrice(Money packagePrice, Quantity unitsPerPackage) {
        Objects.requireNonNull(packagePrice, "packagePrice");
        Objects.requireNonNull(unitsPerPackage, "unitsPerPackage");
        long milli = unitsPerPackage.milli();
        if (milli == 0) {
            throw new MoneyException(MoneyErrorCode.EMPTY_PACKAGE, "A package must hold something");
        }
        try {
            long doubled = Math.addExact(
                    Math.multiplyExact(Math.multiplyExact(2L, packagePrice.cents()), SCALE_PER_CENT), milli);
            return new UnitPrice(doubled / Math.multiplyExact(2L, milli));
        } catch (ArithmeticException e) {
            throw new MoneyException(
                    MoneyErrorCode.OVERFLOW,
                    "%d cents exceeds the supported range".formatted(packagePrice.cents()),
                    e);
        }
    }
}
