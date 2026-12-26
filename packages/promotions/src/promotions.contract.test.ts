import type { Unit } from '@pos-saas/money';
import couponCases from '@pos-saas/contracts/cases/coupon-definition.json' with { type: 'json' };
import cases from '@pos-saas/contracts/cases/promotion-evaluation.json' with { type: 'json' };
import { describe, expect, test } from 'vitest';

import { couponPromotionRule, isOfflineEligible, parseCoupon } from './coupon';
import { evaluatePromotions, type PromotionLine, type StoredPromotionRule } from './promotion-evaluator';
import { parsePromotionRule } from './promotion-rule';

interface CaseLine {
  readonly line_id: string;
  readonly product_id: string;
  readonly category_code: string | null;
  readonly brand: string | null;
  readonly unit_price_e4: number;
  readonly quantity_milli: number;
  readonly unit: string;
}

/** Turns a line of the shared cases into the line the evaluator reads. */
function lineOf(line: CaseLine): PromotionLine {
  return {
    lineId: line.line_id,
    productId: line.product_id,
    categoryCode: line.category_code,
    brand: line.brand,
    unitPriceE4: line.unit_price_e4,
    quantity: { milli: line.quantity_milli, unit: line.unit as Unit },
  };
}

describe('promotion evaluation contract', () => {
  test.each(cases.evaluations)('$name', (evaluation) => {
    const unlocked = 'unlocked_rule_ids' in evaluation ? (evaluation.unlocked_rule_ids as readonly string[]) : [];
    const result = evaluatePromotions(evaluation.rules, evaluation.lines.map(lineOf), { at: evaluation.at, timeZone: evaluation.time_zone }, unlocked);

    expect(
      result.lines.map((line) => ({
        line_id: line.lineId,
        rule_id: line.ruleId,
        applied: line.applied.map((rule) => ({ rule_id: rule.ruleId, discount_cents: rule.discountCents })),
        base_amount_cents: line.baseAmountCents,
        discount_cents: line.discountCents,
        amount_cents: line.amountCents,
      })),
    ).toEqual(evaluation.expected_lines);
    expect(result.totalDiscountCents).toBe(evaluation.expected_total_discount_cents);
    expect(result.skippedRuleIds).toEqual(evaluation.expected_skipped_rule_ids);
  });

  test.each(cases.evaluation_rejections)('$name', (rejection) => {
    const evaluate = (): unknown => evaluatePromotions(rejection.rules, rejection.lines.map(lineOf), { at: rejection.at, timeZone: rejection.time_zone });

    expect(evaluate).toThrow(expect.objectContaining({ code: rejection.expected_error }));
  });
});

describe('promotion rule contract', () => {
  test.each(cases.rule_rejections)('$name', ({ definition, expected_error }) => {
    expect(() => parsePromotionRule(definition)).toThrow(expect.objectContaining({ code: expected_error }));
  });

  test('accepts every rule that an evaluation applies', () => {
    const applied = new Set(cases.evaluations.flatMap((evaluation) => evaluation.expected_lines.map((line) => line.rule_id)));
    const stored: readonly StoredPromotionRule[] = cases.evaluations.flatMap((evaluation): StoredPromotionRule[] => evaluation.rules);
    const rules = stored.filter((rule) => applied.has(rule.id));

    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect([1, 2, 3]).toContain(parsePromotionRule(rule.definition).schemaVersion);
    }
  });
});

describe('coupon definition contract', () => {
  test.each(couponCases.coupons)('$name', (entry) => {
    const coupon = parseCoupon(entry.definition);

    expect(couponPromotionRule(entry.coupon_id, coupon)).toEqual(entry.expected_rule === null ? null : { id: entry.coupon_id, definition: entry.expected_rule });
    expect(isOfflineEligible(coupon)).toBe(entry.expected_offline_eligible);
  });

  test.each(couponCases.rejections)('$name', ({ definition, expected_error }) => {
    expect(() => parseCoupon(definition)).toThrow(expect.objectContaining({ code: expected_error }));
  });
});
