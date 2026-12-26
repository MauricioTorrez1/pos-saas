import { parseQuantity, taxRateOf } from '@pos-saas/money';
import { describe, expect, it, vi } from 'vitest';

import { applySalePromotions, savingsOf, type PromotableLine, type PromotionRuleRecord } from './sale-promotions';

const BRUSH = '0194f000-0000-7000-8000-0000000000b1';
const ROLLER = '0194f000-0000-7000-8000-0000000000b4';
const AT = '2027-03-10T18:00:00.000Z';
const VAT = taxRateOf('rate', 1600);

function line(lineId: string, productId: string, unitPriceE4: number, pieces: number, promotable = true): PromotableLine {
  return { lineId, productId, unitPriceE4, quantity: parseQuantity(String(pieces), 'piece'), taxRate: VAT, promotable };
}

function rule(id: string, action: Record<string, unknown>, productIds: string[], extra: Record<string, unknown> = {}): PromotionRuleRecord {
  return {
    id,
    revision: 3,
    definition: {
      schemaVersion: 2,
      name: `Regla ${id.slice(-2)}`,
      active: true,
      priority: 10,
      stackable: false,
      validFrom: null,
      validUntil: null,
      target: { kind: 'products', productIds },
      condition: { minQuantityMilli: 0 },
      action,
      ...extra,
    },
  };
}

const THREE_FOR_TWO = rule('0194f000-0000-7000-8000-000000000301', { type: 'buy_x_pay_y', buyQuantity: 3, payQuantity: 2 }, [BRUSH]);
const COMBO = rule(
  '0194f000-0000-7000-8000-000000000302',
  { type: 'bundle_price', items: [{ productId: BRUSH, quantityMilli: 1000 }, { productId: ROLLER, quantityMilli: 1000 }], bundlePriceCents: 9_000 },
  [BRUSH, ROLLER],
);

describe('applySalePromotions (F3-14)', () => {
  it('takes a third brush off with a 3x2 and splits the VAT once from what the line costs', () => {
    const [promoted] = applySalePromotions([line('a', BRUSH, 500_000, 3)], [THREE_FOR_TWO], AT);

    expect(promoted!.totals.totalCents).toBe(10_000);
    expect(promoted!.totals.subtotalCents + promoted!.totals.taxCents).toBe(10_000);
    expect(promoted!.promotion).toEqual({
      baseAmountCents: 15_000,
      promotions: [{ ruleId: THREE_FOR_TWO.id, ruleRevision: 3, ruleName: 'Regla 01', discountCents: 5_000 }],
    });
    expect(savingsOf(promoted!.promotion)).toBe(5_000);
  });

  it('spreads the saving of a combo over its lines so they add up to the combo price', () => {
    const promoted = applySalePromotions([line('a', BRUSH, 500_000, 1), line('b', ROLLER, 650_000, 1)], [COMBO], AT);

    expect(promoted.reduce((total, current) => total + current.totals.totalCents, 0)).toBe(9_000);
    expect(promoted.map((current) => savingsOf(current.promotion))).toEqual([1_087, 1_413]);
  });

  it('leaves a line with a special price alone and still evaluates the others', () => {
    const promoted = applySalePromotions([line('a', BRUSH, 450_000, 3, false), line('b', BRUSH, 500_000, 3)], [THREE_FOR_TWO], AT);

    expect(promoted[0]).toMatchObject({ promotion: null, totals: { totalCents: 13_500 } });
    expect(savingsOf(promoted[1]!.promotion)).toBe(5_000);
  });

  it('marks a line the promotions looked at and gave nothing', () => {
    const [promoted] = applySalePromotions([line('a', BRUSH, 500_000, 2)], [THREE_FOR_TWO], AT);

    expect(promoted!.promotion).toEqual({ baseAmountCents: 10_000, promotions: [] });
  });

  it('sells at the regular price and reports the failure when the evaluator cannot run (fail open)', () => {
    const onFailure = vi.fn();

    const [promoted] = applySalePromotions([line('a', BRUSH, 500_000, 3)], [THREE_FOR_TWO], 'not a moment', onFailure);

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(promoted).toMatchObject({ totals: { totalCents: 15_000 }, promotion: { baseAmountCents: 15_000, promotions: [] } });
  });

  it('skips a rule this register cannot read instead of stopping the sale', () => {
    const unreadable: PromotionRuleRecord = { id: '0194f000-0000-7000-8000-000000000303', revision: 1, definition: { schemaVersion: 9 } };

    const [promoted] = applySalePromotions([line('a', BRUSH, 500_000, 3)], [unreadable, THREE_FOR_TWO], AT);

    expect(savingsOf(promoted!.promotion)).toBe(5_000);
  });

  it('counts no savings for a line without promotions', () => {
    expect(savingsOf(null)).toBe(0);
    expect(savingsOf(undefined)).toBe(0);
  });

  it('discounts the product alone and charges the options of the line at their price (F4-14, ADR 0152)', () => {
    // A 3x2 on waffles of $50 with $15 of Nutella each: one waffle is free, the three Nutellas are paid.
    const waffles = { ...line('a', BRUSH, 650_000, 3), extraE4: 150_000 };
    const [promoted] = applySalePromotions([waffles], [THREE_FOR_TWO], AT);

    expect(promoted!.promotion).toEqual({
      baseAmountCents: 19_500,
      promotions: [{ ruleId: THREE_FOR_TWO.id, ruleRevision: 3, ruleName: 'Regla 01', discountCents: 5_000 }],
    });
    expect(promoted!.totals.totalCents).toBe(14_500);
  });

  it('charges a line with options and no promotion at its full price', () => {
    const [promoted] = applySalePromotions([{ ...line('a', ROLLER, 650_000, 2), extraE4: 150_000 }], [THREE_FOR_TWO], AT);

    expect(promoted!.totals.totalCents).toBe(13_000);
    expect(promoted!.promotion).toEqual({ baseAmountCents: 13_000, promotions: [] });
  });
});

