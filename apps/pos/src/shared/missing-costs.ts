/**
 * The products that have no cost yet, and the walk-through that fills it in one by one (E1-76, ADR 0110). A product has no
 * cost when the owner never typed one and no movement of the ledger brought one: the same rule the product panel (F10)
 * uses to show «Sin costo».
 */

import type { TaxRate, Unit } from '@pos-saas/money';

import type { ProductDetail, UpdateProductRequest } from './product-admin';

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

/**
 * The request that gives a product up from the review of the costs: the very request of the red button of the product
 * panel (F10, E1-62), with every field as the product is now and only the state turned off. The codes go as they are, and
 * the register releases them when it gives the product up (ADR 0084).
 *
 * @param detail the product as the register read it last
 * @param ownerPin the PIN of an owner, when a cashier asks
 * @returns the request for `updateProduct`
 */
export function retireRequestOf(detail: ProductDetail, ownerPin: string | null): UpdateProductRequest {
  return {
    productId: detail.id,
    expectedRevision: detail.revision,
    name: detail.name,
    unit: detail.unit,
    taxRate: detail.taxRate,
    unitCostE6: detail.unitCostE6,
    isActive: false,
    barcodes: detail.barcodes,
    ...(ownerPin === null ? {} : { ownerPin }),
  };
}
