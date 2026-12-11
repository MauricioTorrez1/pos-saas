import { MoneyError, parseQuantity } from '@pos-saas/money';

import type { CatalogProduct } from '../../shared/pos-api';
import { formatQuantity } from './format';
import { TYPICAL_MAX_MILLI } from './quantity-entry';

const MILLI_PER_UNIT = 1000;

/** The key that turns the number typed in the lookup box into a multiplier: `12*` and then the scan adds 12 (E1-72). */
export const MULTIPLIER_KEY = '*';

/** The most pieces a multiplier takes, so a code typed by mistake before `*` cannot ring up a million pieces. */
export const MAX_MULTIPLIER_MILLI = 9_999_000;

/** What the number before `*` means. */
export type MultiplierReading =
  | { readonly status: 'not-a-number' }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'ok'; readonly milli: number };

/** What happens when a product is added with a multiplier. */
export type MultipliedQuantity =
  | { readonly status: 'ok'; readonly milli: number }
  /** A measured product whose multiplier passes what a shop sells at once: the quantity dialog asks for confirmation. */
  | { readonly status: 'confirm'; readonly milli: number }
  | { readonly status: 'invalid'; readonly message: string };

const NUMBER = /^\d+(?:\.\d+)?$/u;

/**
 * Reads the text of the lookup box when the cashier presses `*`.
 *
 * @param text what the lookup box holds, such as "12" or "2.5"
 * @returns `not-a-number` when the text is not a number, so `*` is typed as usual; `invalid` with a message the cashier
 * can act on; or `ok` with the multiplier in thousandths
 */
export function readMultiplier(text: string): MultiplierReading {
  const trimmed = text.trim();
  if (!NUMBER.test(trimmed)) {
    return { status: 'not-a-number' };
  }
  try {
    // Thousandths of any unit: whether they must be whole is known only when the product is.
    const { milli } = parseQuantity(trimmed, 'meter');
    if (milli === 0) {
      return { status: 'invalid', message: 'La cantidad debe ser mayor que cero.' };
    }
    if (milli > MAX_MULTIPLIER_MILLI) {
      return { status: 'invalid', message: 'Esa cantidad es demasiado grande. Escribe hasta 9999 y luego *.' };
    }
    return { status: 'ok', milli };
  } catch (error) {
    if (error instanceof MoneyError) {
      return { status: 'invalid', message: 'La cantidad lleva máximo 3 decimales, por ejemplo 2.5*.' };
    }
    throw error;
  }
}

/**
 * Checks a multiplier against the product it is applied to: pieces are whole, and what is measured needs confirmation
 * above what a shop sells at once (E1-08).
 *
 * @param product the product being added
 * @param milli the multiplier in thousandths
 * @returns the quantity to add, or why it cannot be added
 */
export function multipliedQuantity(product: CatalogProduct, milli: number): MultipliedQuantity {
  if (product.unit === 'piece') {
    return milli % MILLI_PER_UNIT === 0
      ? { status: 'ok', milli }
      : { status: 'invalid', message: `${product.name} se vende por pieza: escribe un número entero, por ejemplo 12*.` };
  }
  return milli > TYPICAL_MAX_MILLI[product.unit] ? { status: 'confirm', milli } : { status: 'ok', milli };
}

/**
 * Shows the multiplier waiting for the next product.
 *
 * @param milli the multiplier in thousandths
 * @returns text such as "× 12" or "× 2.5"
 */
export function formatMultiplier(milli: number): string {
  const text = formatQuantity({ milli, unit: 'meter' }).replace(/ m$/u, '');
  return `× ${text.replace(/\.?0+$/u, '')}`;
}
