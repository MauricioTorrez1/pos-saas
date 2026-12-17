/**
 * The products that have no cost yet, and the walk-through that fills it in one by one (E1-76, ADR 0110). A product has no
 * cost when the owner never typed one and no movement of the ledger brought one: the same rule the product panel (F10)
 * uses to show «Sin costo».
 */

import type { TaxRate, Unit } from '@pos-saas/money';

/** The cost a linked supplier price list gives for one base unit of the product (E1-51, E1-66). Only a suggestion. */
export interface CostSuggestion {
  readonly supplierName: string;
  readonly supplierCode: string;
  /** The cost of one base unit before VAT, in millionths of a peso. */
  readonly costE6: number;
  /** The date of the price list, as `YYYY-MM-DD`. */
  readonly listDate: string;
}

/** A product without cost, with what the walk-through shows next to it. */
export interface MissingCostProduct {
  /** UUIDv7 of the product. */
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly taxRate: TaxRate;
  /** The stock from the ledger, in thousandths of the unit. */
  readonly stockMilli: number;
  /** How many sales took it in the last 90 days: the ones that weigh on the reports come first. */
  readonly recentSaleCount: number;
  /** The cheapest linked supplier price, or null when no price list is linked to the product. */
  readonly suggestion: CostSuggestion | null;
}

/** The days of sales that put a product first in the list. */
export const RECENT_SALES_DAYS = 90;
