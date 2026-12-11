import { MAX_INTERMEDIATE, SCALE_PER_CENT } from "./line-amount.js";
import { MoneyError } from "./money-error.js";
import { quantityOf, type Quantity } from "./quantity.js";
import { requireNonNegativeInteger } from "./value-limits.js";

/**
 * Turns the price of a whole package into the price per base unit that its line is charged at (E1-71, ADR 0105): a
 * package of 100 screws at $45.00 sells each screw at $0.45.
 *
 * The line of a package is still quantity × unit price (ADR 0011), so the inventory and the returns stay in the base
 * unit. The price per unit rounds half up to a ten-thousandth of a peso, so when the units do not divide the price, one
 * package may be charged a cent away from the price the owner typed; the product panel shows what one package is
 * really charged with {@link lineAmountCents}.
 *
 * @param packagePriceCents - What one package costs, VAT included, in cents: $45.00 is 4500.
 * @param unitsPerPackage - What one package holds, in the base unit: 100 pieces is `quantityOf(100000, "piece")`.
 * @returns The price per base unit in ten-thousandths of a peso: 4500 for $0.45.
 * @throws {MoneyError} `negative_input`, `fractional_piece`, `empty_package` when the package holds nothing, or
 * `overflow` when the calculation exceeds the range of a Java long.
 */
export function packageUnitPriceE4(packagePriceCents: number, unitsPerPackage: Quantity): number {
  requireNonNegativeInteger(packagePriceCents, "a package price in cents");
  const { milli } = quantityOf(unitsPerPackage.milli, unitsPerPackage.unit);
  if (milli === 0) {
    throw new MoneyError("empty_package", "A package must hold something");
  }
  // round_half_up(cents × 100000 / milli) = floor((2 × cents × 100000 + milli) / (2 × milli)).
  const doubled = 2n * BigInt(packagePriceCents) * SCALE_PER_CENT + BigInt(milli);
  if (doubled > MAX_INTERMEDIATE) {
    throw new MoneyError("overflow", `${packagePriceCents} cents exceeds the supported range`);
  }
  const unitPriceE4 = doubled / (2n * BigInt(milli));
  return Number(unitPriceE4);
}
