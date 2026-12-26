import { saleTotals, type SaleTotals } from '@pos-saas/money';

import { modifiersE4 } from '../../shared/composition';
import { isMiscLineId } from '../../shared/miscellaneous';
import { applySalePromotions, type PromotionRuleRecord } from '../../shared/promotions';
import { lineKeyOf, type SaleLine } from './sale-state';

/** The sale as the customer pays it: each line after its promotions, and the totals of those lines. */
export interface PromotedSale {
  readonly lines: readonly SaleLine[];
  readonly totals: SaleTotals;
}

/**
 * Tells whether promotions may touch a line (ADR 0144): never one whose price is already special. A price typed for this
 * sale, a club list and a package with its own price keep their price, and so does a miscellaneous item. The main
 * process decides the same way when it saves the sale.
 *
 * @param line - The line of the sale.
 * @returns `true` when the line is at the price of the catalog.
 */
export function isPromotable(line: SaleLine): boolean {
  return !isMiscLineId(line.product.id) && line.catalogPriceE4 === undefined && line.publicPriceE4 === undefined && line.packaging?.hasOwnPrice !== true;
}

/**
 * Applies the promotions in force to the sale on the screen (F3-14). A line without a promotion keeps its identity, so
 * the screen redraws only the lines that changed. Any failure leaves the sale at its prices: selling never stops.
 *
 * @param lines - The lines as the cashier rang them up.
 * @param rules - The rules this register keeps.
 * @param at - When the sale happens, ISO 8601.
 * @param onFailure - Told what went wrong when the promotions could not be applied.
 * @param unlockedRuleIds - The rules the coupon of the sale unlocks (F3-15); none without a coupon.
 * @returns The lines after their promotions and the totals the customer pays.
 */
export function promoteSale(
  lines: readonly SaleLine[],
  rules: readonly PromotionRuleRecord[],
  at: string,
  onFailure?: (error: unknown) => void,
  unlockedRuleIds: readonly string[] = [],
): PromotedSale {
  if (rules.length === 0 || lines.length === 0) {
    return { lines, totals: saleTotals(lines.map((line) => line.totals)) };
  }
  const promoted = applySalePromotions(
    lines.map((line) => ({
      lineId: lineKeyOf(line),
      productId: line.product.id,
      // The options keep their price: promotions read the product alone (ADR 0152).
      unitPriceE4: line.product.unitPriceE4 + modifiersE4(line.modifiers),
      extraE4: modifiersE4(line.modifiers),
      quantity: line.quantity,
      taxRate: line.product.taxRate,
      promotable: isPromotable(line),
    })),
    rules,
    at,
    onFailure,
    unlockedRuleIds,
  );
  const result = lines.map((line, index) => {
    const { totals, promotion } = promoted[index]!;
    return promotion === null || promotion.promotions.length === 0 ? line : { ...line, totals, promotion };
  });
  return { lines: result, totals: saleTotals(result.map((line) => line.totals)) };
}
