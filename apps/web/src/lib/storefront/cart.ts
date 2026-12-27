import { isUnit, lineAmountCents, parseQuantity, quantityOf, sumCents, type Unit } from '@pos-saas/money';

/** The most products a cart holds, the same limit the core puts on an order (ADR 0162). */
export const MAX_CART_LINES = 30;
/** The most one line asks for: 9,999 units of its base unit, in thousandths. */
export const MAX_LINE_MILLI = 9_999_000;

/** A product in the cart. The price is only to show an estimate: the core charges the catalog's price. */
export interface CartLine {
  productId: string;
  name: string;
  unit: Unit;
  unitPriceE4: number;
  /** Thousandths of the base unit; pieces are whole. */
  quantityMilli: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The key under which the browser keeps the cart of one storefront, so two storefronts never mix their carts.
 *
 * @param slug - The storefront.
 * @returns The `localStorage` key.
 */
export function cartStorageKey(slug: string): string {
  return `tienda:${slug}:carrito`;
}

/**
 * Reads a quantity typed by the buyer, such as «2» or «1.5», for a product of a unit.
 *
 * @param text - What the buyer typed; a comma works as the decimal point.
 * @param unit - The base unit of the product.
 * @returns The thousandths, or `null` when it is not a positive amount, a fraction of a piece or too much.
 */
export function readQuantity(text: string, unit: Unit): number | null {
  try {
    const milli = parseQuantity(text.trim().replace(',', '.'), unit).milli;
    return milli > 0 && milli <= MAX_LINE_MILLI ? milli : null;
  } catch {
    return null;
  }
}

/**
 * Adds a product to the cart, or adds to its quantity when it is already there.
 *
 * @param cart - The cart now.
 * @param line - The product and how much to add.
 * @returns The new cart, or the same one when it would pass a limit.
 */
export function addToCart(cart: readonly CartLine[], line: CartLine): CartLine[] {
  const existing = cart.find((item) => item.productId === line.productId);
  if (existing) {
    const quantityMilli = existing.quantityMilli + line.quantityMilli;
    if (quantityMilli > MAX_LINE_MILLI) {
      return [...cart];
    }
    return cart.map((item) => (item.productId === line.productId ? { ...line, quantityMilli } : item));
  }
  return cart.length >= MAX_CART_LINES ? [...cart] : [...cart, line];
}

/**
 * Changes how much of a product the cart holds.
 *
 * @param cart - The cart now.
 * @param productId - The product.
 * @param quantityMilli - The new quantity; 0 takes it out.
 * @returns The new cart.
 */
export function setQuantity(cart: readonly CartLine[], productId: string, quantityMilli: number): CartLine[] {
  if (quantityMilli <= 0) {
    return cart.filter((item) => item.productId !== productId);
  }
  return cart.map((item) => (item.productId === productId ? { ...item, quantityMilli } : item));
}

/**
 * The amount of one line with the same rounding as the register and the core (ADR 0011).
 *
 * @param line - The line.
 * @returns Its amount in cents.
 */
export function cartLineCents(line: CartLine): number {
  return lineAmountCents(line.unitPriceE4, quantityOf(line.quantityMilli, line.unit));
}

/**
 * The estimated subtotal of the cart.
 *
 * @param cart - The cart.
 * @returns The sum of its lines in cents.
 */
export function cartSubtotalCents(cart: readonly CartLine[]): number {
  return sumCents(cart.map(cartLineCents));
}

/**
 * Reads a cart the browser kept, dropping anything that does not look like a line: the storage can be edited by hand.
 *
 * @param stored - The text kept in `localStorage`, or `null`.
 * @returns The lines that are valid.
 */
export function parseStoredCart(stored: string | null): CartLine[] {
  if (!stored) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const lines: CartLine[] = [];
  for (const item of parsed) {
    if (lines.length >= MAX_CART_LINES || typeof item !== 'object' || item === null) {
      continue;
    }
    const candidate = item as Record<string, unknown>;
    const { productId, name, unit, unitPriceE4, quantityMilli } = candidate;
    if (
      typeof productId === 'string' &&
      UUID.test(productId) &&
      typeof name === 'string' &&
      name.length > 0 &&
      typeof unit === 'string' &&
      isUnit(unit) &&
      Number.isSafeInteger(unitPriceE4) &&
      (unitPriceE4 as number) > 0 &&
      Number.isSafeInteger(quantityMilli) &&
      (quantityMilli as number) > 0 &&
      (quantityMilli as number) <= MAX_LINE_MILLI &&
      (unit !== 'piece' || (quantityMilli as number) % 1000 === 0) &&
      !lines.some((line) => line.productId === productId)
    ) {
      lines.push({ productId, name, unit, unitPriceE4: unitPriceE4 as number, quantityMilli: quantityMilli as number });
    }
  }
  return lines;
}

/**
 * Shows a quantity in thousandths as the buyer reads it: 2000 pieces is «2», 1500 meters is «1.5».
 *
 * @param milli - The thousandths.
 * @returns The quantity without trailing zeros.
 */
export function quantityText(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const fraction = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
