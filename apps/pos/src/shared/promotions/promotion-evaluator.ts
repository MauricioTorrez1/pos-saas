import { lineAmountCents, MoneyError, quantityOf, type Quantity } from '@pos-saas/money';

import { businessDateOf } from './business-date';
import { parsePromotionRule, PromotionError, type PromotionRuleDefinition } from './promotion-rule';

/** A rule as it is stored: its id and its definition, which may be one this register must skip. */
export interface StoredPromotionRule {
  readonly id: string;
  readonly definition: unknown;
}

/** A line of the sale as the evaluator reads it. */
export interface PromotionLine {
  readonly lineId: string;
  readonly productId: string;
  /** From the catalog; null when the product has none, so no rule of categories applies. */
  readonly categoryCode: string | null;
  /** From the catalog; null when the product has none, so no rule of brands applies. */
  readonly brand: string | null;
  readonly unitPriceE4: number;
  readonly quantity: Quantity;
}

/** When the sale happens and where the business is. */
export interface PromotionMoment {
  /** ISO 8601 with seconds and `Z` or an offset. */
  readonly at: string;
  /** The IANA time zone of the business: `America/Mexico_City`. */
  readonly timeZone: string;
}

/** What the promotions did to one line. */
export interface EvaluatedLine {
  readonly lineId: string;
  /** The rule that won, or null when none applies. */
  readonly ruleId: string | null;
  /** The line before any promotion: quantity × unit price, rounded half up (ADR 0011). */
  readonly baseAmountCents: number;
  readonly discountCents: number;
  /** What the line costs now: base minus discount, never below zero. */
  readonly amountCents: number;
}

/** The result of an evaluation. */
export interface PromotionEvaluation {
  /** One per line, in the order of the lines. */
  readonly lines: readonly EvaluatedLine[];
  readonly totalDiscountCents: number;
  /** Rules whose definition this register cannot use (a later version, an unknown action), in the order they came. */
  readonly skippedRuleIds: readonly string[];
}

interface UsableRule {
  readonly id: string;
  readonly definition: PromotionRuleDefinition;
}

interface Candidate {
  readonly id: string;
  readonly priority: number;
  readonly discountCents: number;
}

const BASIS_POINTS = 10_000n;
const HALF_BASIS_POINT_UNIT = 5_000n;

function isInForce(definition: PromotionRuleDefinition, businessDate: string): boolean {
  return (
    definition.active &&
    (definition.validFrom === null || businessDate >= definition.validFrom) &&
    (definition.validUntil === null || businessDate <= definition.validUntil)
  );
}

function targets(definition: PromotionRuleDefinition, line: PromotionLine): boolean {
  const { target } = definition;
  if (target.kind === 'products') {
    return target.productIds.includes(line.productId);
  }
  if (target.kind === 'categories') {
    return line.categoryCode !== null && target.categoryCodes.includes(line.categoryCode);
  }
  return line.brand !== null && target.brands.includes(line.brand);
}

/**
 * The discount of one rule on one line, rounded once and half up (ADR 0141). The Java twin, `PromotionEvaluator`,
 * computes it with the same integers.
 */
function discountOf(definition: PromotionRuleDefinition, line: PromotionLine, baseCents: number): number {
  const { action } = definition;
  if (action.type === 'percent_off') {
    return Number((BigInt(baseCents) * BigInt(action.percentBp) + HALF_BASIS_POINT_UNIT) / BASIS_POINTS);
  }
  if (action.type === 'amount_off') {
    // An amount off at least the price leaves the line free; below it the product never passes the line.
    return action.amountPerUnitE4 >= line.unitPriceE4 ? baseCents : Math.min(baseCents, lineAmountCents(action.amountPerUnitE4, line.quantity));
  }
  return action.unitPriceE4 >= line.unitPriceE4 ? 0 : baseCents - lineAmountCents(action.unitPriceE4, line.quantity);
}

function wins(candidate: Candidate, best: Candidate | null): boolean {
  if (best === null || candidate.priority !== best.priority) {
    return best === null || candidate.priority > best.priority;
  }
  if (candidate.discountCents !== best.discountCents) {
    return candidate.discountCents > best.discountCents;
  }
  return candidate.id < best.id;
}

function quantitiesByProduct(lines: readonly PromotionLine[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const total = (totals.get(line.productId) ?? 0) + line.quantity.milli;
    if (!Number.isSafeInteger(total)) {
      throw new MoneyError('overflow', `the quantity of ${line.productId} exceeds the supported range`);
    }
    totals.set(line.productId, total);
  }
  return totals;
}

function usableRules(rules: readonly StoredPromotionRule[]): { usable: UsableRule[]; skipped: string[] } {
  const usable: UsableRule[] = [];
  const skipped: string[] = [];
  for (const rule of rules) {
    try {
      usable.push({ id: rule.id, definition: parsePromotionRule(rule.definition) });
    } catch (error) {
      if (!(error instanceof PromotionError)) {
        throw error;
      }
      skipped.push(rule.id);
    }
  }
  return { usable, skipped };
}

/**
 * Applies the promotions in force to a sale without internet (F3-11, ADR 0141). Each line gets at most one rule: the
 * highest priority, then the largest discount, then the smallest id. A rule that would give nothing does not count, so
 * a new price above the current one never wins over a real discount. The core runs the same rules on the same lines
 * (F3-12) and gets the same cents, as the shared cases prove.
 *
 * @param rules - Every stored rule of the business; paused, expired and unusable ones are filtered here.
 * @param lines - The lines of the sale, in the order of the ticket.
 * @param moment - When the sale happens, which picks the business day in the time zone of the business.
 * @returns Each line with its rule and discount, the total discount, and the rules that were skipped.
 * @throws {PromotionError} `invalid_moment` or `invalid_time_zone`.
 * @throws {MoneyError} When a line is invalid: `fractional_piece`, `negative_input` or `overflow`.
 */
export function evaluatePromotions(
  rules: readonly StoredPromotionRule[],
  lines: readonly PromotionLine[],
  moment: PromotionMoment,
): PromotionEvaluation {
  const businessDate = businessDateOf(moment.at, moment.timeZone);
  const checkedLines = lines.map((line) => ({ ...line, quantity: quantityOf(line.quantity.milli, line.quantity.unit) }));
  const baseAmounts = checkedLines.map((line) => lineAmountCents(line.unitPriceE4, line.quantity));
  const quantities = quantitiesByProduct(checkedLines);
  const { usable, skipped } = usableRules(rules);
  const inForce = usable.filter((rule) => isInForce(rule.definition, businessDate));

  const evaluated = checkedLines.map((line, index): EvaluatedLine => {
    const baseAmountCents = baseAmounts[index]!;
    let best: Candidate | null = null;
    for (const { id, definition } of inForce) {
      if (!targets(definition, line) || (quantities.get(line.productId) ?? 0) < definition.condition.minQuantityMilli) {
        continue;
      }
      const candidate = { id, priority: definition.priority, discountCents: discountOf(definition, line, baseAmountCents) };
      if (candidate.discountCents > 0 && wins(candidate, best)) {
        best = candidate;
      }
    }
    const discountCents = best?.discountCents ?? 0;
    return { lineId: line.lineId, ruleId: best?.id ?? null, baseAmountCents, discountCents, amountCents: baseAmountCents - discountCents };
  });

  return {
    lines: evaluated,
    totalDiscountCents: evaluated.reduce((total, line) => total + line.discountCents, 0),
    skippedRuleIds: skipped,
  };
}
