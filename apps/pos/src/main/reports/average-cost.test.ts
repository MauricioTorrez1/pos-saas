import { describe, expect, it } from 'vitest';

import { averageCostE6, costInCents, costWithVatInCents, divideHalfUp, unitCostWithVatE6 } from './average-cost';

describe('the weighted average cost', () => {
  it('is unknown without an entry that has a cost', () => {
    expect(averageCostE6([])).toBeNull();
  });

  it('is the cost of the first entry', () => {
    expect(averageCostE6([{ quantityMilli: 10_000, unitCostE6: 5_000_000, stockBeforeMilli: 0 }])).toBe(5_000_000);
  });

  it('mixes a second entry with the stock that is left, not with what was bought before', () => {
    // 10 units at $5.00 and 4 sold leaves 6; 6 more at $8.00 give (6 × 5 + 6 × 8) / 12 = $6.50.
    expect(
      averageCostE6([
        { quantityMilli: 10_000, unitCostE6: 5_000_000, stockBeforeMilli: 0 },
        { quantityMilli: 6_000, unitCostE6: 8_000_000, stockBeforeMilli: 6_000 },
      ]),
    ).toBe(6_500_000);
  });

  it('rounds half up in millionths of a peso', () => {
    // (1 × 1.000000 + 2 × 1.000001) / 3 = 1.000000666…, which is 1000001 millionths.
    expect(
      averageCostE6([
        { quantityMilli: 1_000, unitCostE6: 1_000_000, stockBeforeMilli: 0 },
        { quantityMilli: 2_000, unitCostE6: 1_000_001, stockBeforeMilli: 1_000 },
      ]),
    ).toBe(1_000_001);
    // (1 × 0 + 1 × 1) / 2 = 0.5 millionths, which rounds up to 1.
    expect(
      averageCostE6([
        { quantityMilli: 1_000, unitCostE6: 0, stockBeforeMilli: 0 },
        { quantityMilli: 1_000, unitCostE6: 1, stockBeforeMilli: 1_000 },
      ]),
    ).toBe(1);
  });

  it('takes the cost of the entry when the shelf was empty or negative and the entry leaves stock', () => {
    expect(
      averageCostE6([
        { quantityMilli: 5_000, unitCostE6: 5_000_000, stockBeforeMilli: 0 },
        { quantityMilli: 8_000, unitCostE6: 9_000_000, stockBeforeMilli: -2_000 },
      ]),
    ).toBe(9_000_000);
  });

  it('keeps the average when an entry still leaves the stock at zero or below', () => {
    expect(
      averageCostE6([
        { quantityMilli: 5_000, unitCostE6: 5_000_000, stockBeforeMilli: 0 },
        { quantityMilli: 2_000, unitCostE6: 9_000_000, stockBeforeMilli: -2_000 },
      ]),
    ).toBe(5_000_000);
  });

  it('does not overflow with large stock and costs', () => {
    const huge = 9_000_000_000_000;
    expect(averageCostE6([{ quantityMilli: 1, unitCostE6: 1_000_000_000, stockBeforeMilli: huge }, { quantityMilli: 1, unitCostE6: 1_000_000_000, stockBeforeMilli: huge }])).toBe(1_000_000_000);
  });

  it('prices an amount to the cent, rounding half up', () => {
    // 3.275 m at $5.00 is $16.375, which is 1637.5 cents.
    expect(costInCents(3_275, 5_000_000)).toBe(1_638);
    expect(costInCents(1_000, 60_000_000)).toBe(6_000);
    expect(costInCents(0, 60_000_000)).toBe(0);
    expect(divideHalfUp(5n, 2n)).toBe(3n);
    expect(divideHalfUp(4n, 3n)).toBe(1n);
  });
});

describe('the cost with VAT (E1-73)', () => {
  it('adds the VAT of the product to the cost, rounding once to the cent', () => {
    // 3 units at $10.333333 without VAT: $31.00 without VAT, $35.96 with 16 % VAT.
    expect(costInCents(3_000, 10_333_333)).toBe(3_100);
    expect(costWithVatInCents(3_000, 10_333_333, 1_600)).toBe(3_596);
  });

  it('leaves an exempt or 0 % product at the same cost', () => {
    expect(costWithVatInCents(2_500, 4_000_000, 0)).toBe(costInCents(2_500, 4_000_000));
  });

  it('uses the border rate of 8 % when the product has it', () => {
    expect(costWithVatInCents(1_000, 50_000_000, 800)).toBe(5_400);
  });

  it('rounds half up and never uses floating point on big amounts', () => {
    // 1 000 000 units at $999.999999 with 16 %: exact integers all the way.
    expect(costWithVatInCents(1_000_000_000, 999_999_999, 1_600)).toBe(115_999_999_884);
    expect(costWithVatInCents(1, 1, 1_600)).toBe(0);
  });

  it('gives the unit cost with VAT in millionths', () => {
    expect(unitCostWithVatE6(10_000_000, 1_600)).toBe(11_600_000);
    expect(unitCostWithVatE6(3, 1_600)).toBe(3);
  });
});
