import type { Unit } from '@pos-saas/money';

import type { OwnerRefusalResult } from './supplier-order';

/** The most products one count or one sheet of levels takes, so the counting fits in a while. */
export const MAX_COUNT_PRODUCTS = 100;

/** How many products a count takes when the owner does not say. */
export const DEFAULT_COUNT_PRODUCTS = 20;

/** The days of sales the ABC class and the daily sales look at. */
export const ABC_WINDOW_DAYS = 90;

/**
 * How the products of a count are chosen: by a text in their name or code, the products that make 80 % of what was sold
 * (class A), at random, or the ones at or below their reorder point. The products have no category or location yet.
 */
export type CountSelection = 'search' | 'abc' | 'random' | 'low_stock';

/** What the owner asks to count. */
export interface ChooseProductsRequest {
  readonly selection: CountSelection;
  /** The text to look for, only for `search`. */
  readonly text: string | null;
  /** At most this many products, from 1 to 100. */
  readonly size: number;
}

/** A product to count, without what the register thinks it has: the count is blind. */
export interface CountSheetLine {
  readonly lineNumber: number;
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly barcode: string | null;
  /** What was typed before, while the count is open, or null. */
  readonly countedMilli: number | null;
}

/** A count that is open, as the list shows it. */
export interface OpenCount {
  readonly id: string;
  readonly folio: number;
  readonly selection: CountSelection;
  readonly criteria: string | null;
  readonly startedAt: string;
  readonly lineCount: number;
  readonly countedLines: number;
}

/** The sheet to count with. */
export interface CountSheet {
  readonly id: string;
  readonly folio: number;
  readonly startedAt: string;
  readonly lines: readonly CountSheetLine[];
}

/** One line of the review: what the ledger had when the count started, what was counted, and the difference. */
export interface CountReviewLine {
  readonly lineNumber: number;
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly expectedMilli: number;
  /** Null when the line was left without counting: it is not adjusted. */
  readonly countedMilli: number | null;
  readonly differenceMilli: number;
  /** The difference at the cost of the product, in cents, below zero for a shortage; null when the cost is not known. */
  readonly differenceCents: number | null;
  /** The product moved (a sale, a receipt) after the count started, so the owner should look at it again. */
  readonly movedSinceStart: boolean;
}

/** The review of a count before approving it. */
export interface CountReview {
  readonly id: string;
  readonly folio: number;
  readonly startedAt: string;
  readonly lines: readonly CountReviewLine[];
  /** The sum of the differences that have a cost, in cents. */
  readonly netDifferenceCents: number;
}

/** What was counted of each line; an empty line keeps it without counting. */
export interface SaveCountRequest {
  readonly countId: string;
  readonly lines: readonly { readonly lineNumber: number; readonly countedMilli: number | null }[];
}

export type StartCountResult =
  | { readonly status: 'started'; readonly sheet: CountSheet }
  /** Nothing matched the selection. */
  | { readonly status: 'no_products' };

export type SaveCountResult = { readonly status: 'saved'; readonly review: CountReview } | { readonly status: 'not_found' } | { readonly status: 'closed' };

/** Approving or discarding a count. */
export interface CloseCountRequest {
  readonly countId: string;
  readonly ownerPin?: string;
}

export type ApproveCountResult =
  | { readonly status: 'approved'; readonly adjustedLines: number; readonly netDifferenceCents: number }
  | { readonly status: 'not_found' }
  | { readonly status: 'closed' }
  /** Nothing was counted yet. */
  | { readonly status: 'nothing_counted' }
  | OwnerRefusalResult;

export type DiscardCountResult = { readonly status: 'discarded' } | { readonly status: 'not_found' } | { readonly status: 'closed' };

/** A product of the sheet of minimums and maximums. */
export interface LevelSheetLine {
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly stockMilli: number;
  /** What sold per day over the last 90 days, in thousandths of the unit. */
  readonly dailySalesMilli: number;
  readonly minimumMilli: number | null;
  readonly reorderPointMilli: number | null;
  readonly maximumMilli: number | null;
}

/** The levels of several products, saved together with one approval. */
export interface SetReorderLevelsRequest {
  readonly levels: readonly { readonly productId: string; readonly minimumMilli: number; readonly reorderPointMilli: number | null; readonly maximumMilli: number | null }[];
  readonly ownerPin?: string;
}

export type SetReorderLevelsResult =
  | { readonly status: 'saved'; readonly saved: number }
  | { readonly status: 'product_not_found'; readonly productId: string }
  | OwnerRefusalResult;

/**
 * Writes the folio of a count.
 *
 * @param folio the folio, from 1
 * @returns such as "CC-0001"
 */
export function formatCountFolio(folio: number): string {
  return `CC-${String(folio).padStart(4, '0')}`;
}
