'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { cartStorageKey, parseStoredCart, type CartLine } from '@/lib/storefront/cart';

/** Tells every component of this tab that a cart changed; `storage` only reaches the other tabs. */
const CHANGED = 'tienda:carrito-cambio';
const EMPTY: CartLine[] = [];
const snapshots = new Map<string, { text: string | null; lines: CartLine[] }>();

function read(slug: string): CartLine[] {
  const text = window.localStorage.getItem(cartStorageKey(slug));
  const kept = snapshots.get(slug);
  if (kept && kept.text === text) {
    return kept.lines;
  }
  const lines = parseStoredCart(text);
  snapshots.set(slug, { text, lines });
  return lines;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/**
 * The cart of a storefront kept in this browser, shared by every component of the page and of the other tabs. The
 * server renders it empty; the browser fills it in once it loads.
 *
 * @param slug - The storefront.
 * @returns The lines and a function that replaces them.
 */
export function useCart(slug: string): [CartLine[], (lines: CartLine[]) => void] {
  const lines = useSyncExternalStore(subscribe, () => read(slug), () => EMPTY);
  const save = useCallback(
    (next: CartLine[]) => {
      if (next.length === 0) {
        window.localStorage.removeItem(cartStorageKey(slug));
      } else {
        window.localStorage.setItem(cartStorageKey(slug), JSON.stringify(next));
      }
      window.dispatchEvent(new Event(CHANGED));
    },
    [slug],
  );
  return [lines, save];
}
