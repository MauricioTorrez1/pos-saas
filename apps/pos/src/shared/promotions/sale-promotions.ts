import { lineTotals, splitIncludedTax, type LineTotals, type Quantity, type TaxRate } from '@pos-saas/money';

import { evaluatePromotions, parsePromotionRule, type StoredPromotionRule } from '@pos-saas/promotions';

/** The time zone of the business, which decides the day a rule is in force (ADR 0141). */
export const BUSINESS_TIME_ZONE = 'America/Mexico_City';

/** A rule as this register keeps it: what the evaluator reads, and the revision the sale records. */
export interface PromotionRuleRecord extends StoredPromotionRule {
  readonly revision: number;
}

/** One promotion a line got, as the sale stores it and the ticket prints it (F3-14). */
export interface AppliedPromotion {
  readonly ruleId: string;
  readonly ruleRevision: number;
  readonly ruleName: string;
  readonly discountCents: number;
}

/**
 * What the promotions did to a line they could touch. A line that took none still has it, with no promotions, so the
 * core can tell a line that got nothing from a line promotions never looked at (ADR 0144).
 */
export interface LinePromotion {
  /** The line before promotions: quantity × unit price, rounded half up. */
  readonly baseAmountCents: number;
  /** In the order they applied; empty when none did. */
  readonly promotions: readonly AppliedPromotion[];
}

/** A line of the sale as the promotions see it. */
export interface PromotableLine {
  readonly lineId: string;
  readonly productId: string;
  readonly unitPriceE4: number;
  readonly quantity: Quantity;
  readonly taxRate: TaxRate;
  /**
   * False for a line whose price is already special: typed by hand for this sale, a club list, a package with its own
   * price, or a miscellaneous item. Those keep their price and promotions never touch them (ADR 0144).
   */
  readonly promotable: boolean;
  /**
   * The part of `unitPriceE4` that is the modifiers the buyer chose, such as a topping (F4-14, ADR 0152). Promotions
   * read the price of the product without it and never discount it; absent means none.
   */
  readonly extraE4?: number;
}

/** A line after the promotions. */
export interface PromotedLine {
  readonly lineId: string;
  /** Its base, its VAT and its total, split once from what the line costs after its discount (ADR 0023). */
  readonly totals: LineTotals;
  /** Null for a line promotions may not touch. */
  readonly promotion: LinePromotion | null;
}

function nameOf(rule: PromotionRuleRecord | undefined): string {
  try {
    return parsePromotionRule(rule?.definition).name;
  } catch {
    return 'Promoción';
  }
}

/**
 * Applies the promotions in force to the lines of a sale, the same way on the screen and when the sale is saved (F3-14,
 * ADR 0144). It never stops a sale: any error of a rule or of the evaluator leaves every line at its price and is
 * reported through `onFailure`, because the register must always be able to sell in cash (fail open).
 *
 * @param lines - The lines in the order of the ticket.
 * @param rules - The rules this register keeps.
 * @param at - When the sale happens, ISO 8601.
 * @param onFailure - Told what went wrong when the promotions could not be applied.
 * @param unlockedRuleIds - The rules marked `couponOnly` that the coupon of the sale unlocks (F3-15, ADR 0153); none
 * without a coupon.
 * @returns One line per line, with its totals after the discount and what each promotion took off.
 */
export function applySalePromotions(
  lines: readonly PromotableLine[],
  rules: readonly PromotionRuleRecord[],
  at: string,
  onFailure: (error: unknown) => void = () => undefined,
  unlockedRuleIds: readonly string[] = [],
): PromotedLine[] {
  const promotable = lines.filter((line) => line.promotable);
  const regular = (line: PromotableLine): LineTotals => lineTotals(line.unitPriceE4, line.quantity, line.taxRate);
  if (promotable.length === 0 || rules.length === 0) {
    return lines.map((line) => {
      const totals = regular(line);
      return { lineId: line.lineId, totals, promotion: line.promotable ? { baseAmountCents: totals.totalCents, promotions: [] } : null };
    });
  }
  let evaluated: ReadonlyMap<string, { amountCents: number; baseAmountCents: number; applied: readonly { ruleId: string; discountCents: number }[] }>;
  try {
    const evaluation = evaluatePromotions(
      rules,
      promotable.map((line) => ({
        lineId: line.lineId,
        productId: line.productId,
        categoryCode: null,
        brand: null,
        unitPriceE4: line.unitPriceE4 - (line.extraE4 ?? 0),
        quantity: line.quantity,
      })),
      { at, timeZone: BUSINESS_TIME_ZONE },
      unlockedRuleIds,
    );
    evaluated = new Map(evaluation.lines.map((line) => [line.lineId, line]));
  } catch (error) {
    onFailure(error);
    evaluated = new Map();
  }
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  return lines.map((line): PromotedLine => {
    if (!line.promotable) {
      return { lineId: line.lineId, totals: regular(line), promotion: null };
    }
    const result = evaluated.get(line.lineId);
    if (result === undefined || result.applied.length === 0) {
      const totals = regular(line);
      return { lineId: line.lineId, totals, promotion: { baseAmountCents: totals.totalCents, promotions: [] } };
    }
    // The modifiers keep their price: the line costs the discounted product plus them (ADR 0152).
    const fullBaseCents = regular(line).totalCents;
    const extrasCents = fullBaseCents - result.baseAmountCents;
    return {
      lineId: line.lineId,
      totals: splitIncludedTax(result.amountCents + extrasCents, line.taxRate),
      promotion: {
        baseAmountCents: fullBaseCents,
        promotions: result.applied.map((applied) => {
          const rule = byId.get(applied.ruleId);
          return { ruleId: applied.ruleId, ruleRevision: rule?.revision ?? 1, ruleName: nameOf(rule), discountCents: applied.discountCents };
        }),
      },
    };
  });
}

/**
 * Tells how much the promotions took off a line.
 *
 * @param promotion - What the promotions did to the line, or null.
 * @returns The sum of its discounts, 0 when it has none.
 */
export function savingsOf(promotion: LinePromotion | null | undefined): number {
  return promotion?.promotions.reduce((total, applied) => total + applied.discountCents, 0) ?? 0;
}
