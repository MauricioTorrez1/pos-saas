import type { Buckets, StatementLine } from './types';

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** The words of a movement of the account. */
export const ENTRY_WORDS: Record<StatementLine['kind'], string> = {
  charge: 'Compra a crédito',
  payment: 'Abono',
  refund: 'Devolución',
};

/** The words of how a payment came in. */
export const METHOD_WORDS: Record<string, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card_manual: 'Tarjeta (terminal aparte)',
};

/**
 * Reads a credit limit typed in pesos, such as `5,000` or `2500.50`. Zero is a limit too: it takes the credit away.
 *
 * @param typed - The limit as typed.
 * @returns The limit in whole cents, or null when it is not an amount with at most two decimals.
 */
export function parseLimitCents(typed: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/u.exec(typed.replace(/[\s$,]/gu, ''));
  if (!match) {
    return null;
  }
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/**
 * Keeps a day of a query string only when it is `yyyy-MM-dd`, so a bad link shows the default period instead of an error.
 *
 * @param raw - The value of the query string.
 * @returns The day, or null.
 */
export function dayOrNull(raw: string | undefined): string | null {
  return raw !== undefined && DAY.test(raw) ? raw : null;
}

/**
 * Adds up the buckets of a balance.
 *
 * @param buckets - What is owed by age.
 * @returns The whole balance in cents.
 */
export function totalOf(buckets: Buckets): number {
  return buckets.upTo30Cents + buckets.upTo60Cents + buckets.upTo90Cents + buckets.over90Cents;
}
