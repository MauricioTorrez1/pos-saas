import type { EntryMode } from './quantity-entry';

/** Where this register keeps the products last sold by amount. One register, one list (ADR 0086). */
const STORAGE_KEY = 'pos.amount-entry-products';

/** Enough for every product sold by weight, length or volume in a hardware store, and small enough to read at once. */
const MAX_REMEMBERED = 500;

/** The part of `Storage` this needs, so a test can hand in its own. */
export type EntryModeStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Tells how the quantity dialog opens for a product: by amount if that is how it was last sold on this register, and
 * by quantity otherwise, which is the default (E1-64).
 *
 * @param productId the product
 * @param storage where the register keeps it; the window's local storage by default
 * @returns `amount` or `quantity`
 */
export function rememberedEntryMode(productId: string, storage: EntryModeStorage | undefined = defaultStorage()): EntryMode {
  return readProducts(storage).includes(productId) ? 'amount' : 'quantity';
}

/**
 * Remembers how a product was just added, so the dialog opens the same way next time. Failing to save only loses the
 * preference, so it never stops a sale.
 *
 * @param productId the product
 * @param mode how its quantity was typed
 * @param storage where the register keeps it; the window's local storage by default
 */
export function rememberEntryMode(productId: string, mode: EntryMode, storage: EntryModeStorage | undefined = defaultStorage()): void {
  if (storage === undefined) {
    return;
  }
  const others = readProducts(storage).filter((id) => id !== productId);
  const products = mode === 'amount' ? [productId, ...others].slice(0, MAX_REMEMBERED) : others;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(products));
  } catch {
    // A full or blocked storage only means the dialog opens by quantity next time.
  }
}

function readProducts(storage: EntryModeStorage | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function defaultStorage(): EntryModeStorage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}
