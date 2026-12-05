import { HALF_CENT, MAX_INTERMEDIATE, SCALE_PER_CENT } from "./line-amount.js";
import { MoneyError } from "./money-error.js";
import { quantityOf, type Quantity } from "./quantity.js";
import { isUnit, type Unit } from "./unit.js";
import { requireNonNegativeInteger } from "./value-limits.js";

const MILLI_PER_PIECE = 1000n;

/**
 * Works out how much of a product a customer gets for an amount of money, such as $10.00 of oakum (E1-64, ADR 0085).
 *
 * The result is the largest quantity, in thousandths of the unit (whole pieces for `piece`), whose line amount, rounded
 * half up by {@link lineAmountCents}, does not pass the amount asked for. So the customer is never charged more than
 * they asked, and the line may come out up to a few cents below it: $10.00 of nails at $45.00/kg is 0.222 kg, and its
 * line is $9.99.
 *
 * @param amountCents - What the customer wants to spend, in cents: $10.00 is 1000.
 * @param unitPriceE4 - The price the line is charged at, in ten-thousandths of a peso: a special price, if there is one.
 * @param unit - The unit of the product.
 * @returns The quantity to sell.
 * @throws {MoneyError} `negative_input` for a negative amount or price, `unknown_unit`, `zero_price` when the price is
 * zero, `amount_too_small` when the amount does not reach the smallest quantity of the unit, or `overflow` when the
 * calculation exceeds the range of a Java long.
 */
export function quantityForAmount(amountCents: number, unitPriceE4: number, unit: Unit): Quantity {
  requireNonNegativeInteger(amountCents, "an amount in cents");
  requireNonNegativeInteger(unitPriceE4, "a unit price");
  if (!isUnit(unit)) {
    throw new MoneyError("unknown_unit", `Expected piece, meter, kilogram, or liter, got ${String(unit)}`);
  }
  if (unitPriceE4 === 0) {
    throw new MoneyError("zero_price", "A product with no price has no quantity for an amount");
  }

  // The line amount rounds half up, so it stays within the amount while price × quantity is below amount + half a cent.
  const largestProduct = BigInt(amountCents) * SCALE_PER_CENT + HALF_CENT - 1n;
  if (largestProduct > MAX_INTERMEDIATE) {
    throw new MoneyError("overflow", `${amountCents} cents exceeds the supported range`);
  }
  let milli = largestProduct / BigInt(unitPriceE4);
  if (unit === "piece") {
    milli -= milli % MILLI_PER_PIECE;
  }
  if (milli === 0n) {
    throw new MoneyError("amount_too_small", `${amountCents} cents does not reach the smallest quantity of ${unit}`);
  }
  if (milli > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MoneyError("overflow", `${milli} thousandths exceeds the supported range`);
  }
  return quantityOf(Number(milli), unit);
}
