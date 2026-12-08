import { taxRateOf } from '@pos-saas/money';
import { describe, expect, it } from 'vitest';

import {
  addMonths,
  costFloorPriceE4,
  DEFAULT_CLUB_SETTINGS,
  earningCents,
  lineEarns,
  listUnitPriceE4,
  maxRedeemableCents,
  pointsFor,
  pointsToRestore,
  pointsToReverse,
  priceListProblem,
  readLedger,
  settingsProblem,
  type LoyaltyEntry,
} from './club';

const VAT = taxRateOf('rate', 1600);

function entry(partial: Partial<LoyaltyEntry> & Pick<LoyaltyEntry, 'id' | 'kind' | 'points' | 'occurredAt'>): LoyaltyEntry {
  return { expiresAt: null, lotId: null, saleFolio: null, ...partial };
}

describe('list prices', () => {
  it('takes the share off the public price and rounds to whole cents', () => {
    // $123.45 less 10 % is $111.105, which rounds half up to $111.11.
    expect(listUnitPriceE4({ publicPriceE4: 1_234_500, discountBp: 1_000, specialPriceE4: null, floorPriceE4: null })).toBe(1_111_100);
  });

  it('uses the special price of the product before the share', () => {
    expect(listUnitPriceE4({ publicPriceE4: 1_000_000, discountBp: 1_000, specialPriceE4: 850_000, floorPriceE4: null })).toBe(850_000);
  });

  it('never sells below the cost with VAT', () => {
    // Cost $80 before VAT is $92.80 with it; 20 % off $100 would be $80.
    const floor = costFloorPriceE4(80_000_000, VAT);
    expect(floor).toBe(928_000);
    expect(listUnitPriceE4({ publicPriceE4: 1_000_000, discountBp: 2_000, specialPriceE4: null, floorPriceE4: floor })).toBe(928_000);
  });

  it('never charges a member more than the public price', () => {
    expect(listUnitPriceE4({ publicPriceE4: 500_000, discountBp: 0, specialPriceE4: 600_000, floorPriceE4: null })).toBe(500_000);
    // A cost above the public price leaves the public price, not a higher one.
    expect(listUnitPriceE4({ publicPriceE4: 500_000, discountBp: 1_000, specialPriceE4: null, floorPriceE4: 700_000 })).toBe(500_000);
  });

  it('rounds the floor up to the cent', () => {
    expect(costFloorPriceE4(1_234_567, VAT)).toBe(14_400);
    expect(costFloorPriceE4(null, VAT)).toBeNull();
  });
});

describe('earning points', () => {
  const line = { lineTotalCents: 10_000, unitPriceE4: 1_000_000, taxRate: VAT, isMiscellaneous: false } as const;

  it('pays points only on lines above the margin floor', () => {
    // $100 with VAT is $86.21 before it; a cost of $85 leaves 1.4 %, below 5 %.
    expect(lineEarns({ ...line, unitCostE6: 85_000_000 }, 500)).toBe(false);
    expect(lineEarns({ ...line, unitCostE6: 60_000_000 }, 500)).toBe(true);
    expect(lineEarns({ ...line, unitCostE6: 85_000_000 }, 0)).toBe(true);
  });

  it('lets a product with no known cost earn, and never a miscellaneous item', () => {
    expect(lineEarns({ ...line, unitCostE6: null }, 500)).toBe(true);
    expect(lineEarns({ ...line, unitCostE6: null, isMiscellaneous: true }, 0)).toBe(false);
  });

  it('leaves out what went on credit or was paid with points', () => {
    expect(earningCents(30_000, 50_000, 50_000)).toBe(30_000);
    expect(earningCents(30_000, 50_000, 20_000)).toBe(12_000);
    expect(earningCents(30_000, 50_000, 0)).toBe(0);
  });

  it('rounds the points down', () => {
    expect(pointsFor(19_999, 10_000)).toBe(1);
    expect(pointsFor(9_999, 10_000)).toBe(0);
    expect(pointsFor(-5, 10_000)).toBe(0);
  });
});

describe('returns', () => {
  const sale = { eligibleCents: 50_000, totalCents: 60_000, paidNowCents: 60_000, centsPerPoint: 10_000, netPoints: 5 };

  it('takes back the points of what came back', () => {
    expect(pointsToReverse(sale, 20_000)).toBe(2);
    expect(pointsToReverse(sale, 50_000)).toBe(5);
  });

  it('takes back nothing when what came back earned nothing', () => {
    expect(pointsToReverse(sale, 0)).toBe(0);
  });

  it('only takes back what a second return adds', () => {
    // The first return of $20,000 took 2 points; the second brings the total back to $35,000.
    expect(pointsToReverse({ ...sale, netPoints: 3 }, 35_000)).toBe(2);
  });

  it('gives back the points of a sale paid with them, all of them on a full return', () => {
    const redemption = { redeemedPoints: 7, redeemedCents: 700, restoredPoints: 0 };
    expect(pointsToRestore(redemption, 350)).toBe(4);
    expect(pointsToRestore({ ...redemption, restoredPoints: 4 }, 700)).toBe(3);
    expect(pointsToRestore(redemption, 0)).toBe(0);
  });
});

describe('redeeming', () => {
  it('never takes the sale below its cost', () => {
    expect(maxRedeemableCents({ totalCents: 10_000, costCents: 9_250, balancePoints: 100, pointValueCents: 100 })).toBe(700);
  });

  it('never passes the balance and keeps whole points', () => {
    expect(maxRedeemableCents({ totalCents: 10_000, costCents: 0, balancePoints: 3, pointValueCents: 150 })).toBe(450);
    expect(maxRedeemableCents({ totalCents: 10_000, costCents: 9_901, balancePoints: 3, pointValueCents: 150 })).toBe(0);
    expect(maxRedeemableCents({ totalCents: 10_000, costCents: 0, balancePoints: -2, pointValueCents: 100 })).toBe(0);
  });
});

describe('the points ledger', () => {
  it('adds up every movement', () => {
    const ledger = readLedger(
      [
        entry({ id: '1', kind: 'earn', points: 10, occurredAt: '2026-01-01T10:00:00.000Z' }),
        entry({ id: '2', kind: 'redeem', points: -4, occurredAt: '2026-01-02T10:00:00.000Z' }),
        entry({ id: '3', kind: 'restore', points: 2, occurredAt: '2026-01-03T10:00:00.000Z' }),
      ],
      '2026-02-01T00:00:00.000Z',
    );
    expect(ledger).toEqual({ balancePoints: 8, dueExpiries: [] });
  });

  it('expires what is left of the oldest lots, spending them first', () => {
    const entries = [
      entry({ id: '1', kind: 'earn', points: 10, occurredAt: '2026-01-01T10:00:00.000Z', expiresAt: '2026-07-01T10:00:00.000Z' }),
      entry({ id: '2', kind: 'earn', points: 5, occurredAt: '2026-03-01T10:00:00.000Z', expiresAt: '2026-09-01T10:00:00.000Z' }),
      entry({ id: '3', kind: 'redeem', points: -12, occurredAt: '2026-04-01T10:00:00.000Z' }),
    ];
    // The redeem spent the first lot and 2 points of the second.
    expect(readLedger(entries, '2026-08-01T00:00:00.000Z').dueExpiries).toEqual([]);
    expect(readLedger(entries, '2026-10-01T00:00:00.000Z').dueExpiries).toEqual([
      { lotId: '2', points: 3, expiresAt: '2026-09-01T10:00:00.000Z' },
    ]);
  });

  it('does not spend a lot that had expired, and expires it once', () => {
    const entries = [
      entry({ id: '1', kind: 'earn', points: 10, occurredAt: '2026-01-01T10:00:00.000Z', expiresAt: '2026-02-01T10:00:00.000Z' }),
      entry({ id: '2', kind: 'expire', points: -10, occurredAt: '2026-02-01T10:00:00.000Z', lotId: '1' }),
      entry({ id: '3', kind: 'earn', points: 4, occurredAt: '2026-03-01T10:00:00.000Z' }),
      entry({ id: '4', kind: 'redeem', points: -4, occurredAt: '2026-03-02T10:00:00.000Z' }),
    ];
    expect(readLedger(entries, '2026-12-01T00:00:00.000Z')).toEqual({ balancePoints: 0, dueExpiries: [] });
  });

  it('lets a return leave a debt that the next points pay first', () => {
    const entries = [
      entry({ id: '1', kind: 'earn', points: 5, occurredAt: '2026-01-01T10:00:00.000Z' }),
      entry({ id: '2', kind: 'redeem', points: -5, occurredAt: '2026-01-02T10:00:00.000Z' }),
      entry({ id: '3', kind: 'reverse', points: -5, occurredAt: '2026-01-03T10:00:00.000Z' }),
      entry({ id: '4', kind: 'earn', points: 8, occurredAt: '2026-02-01T10:00:00.000Z', expiresAt: '2026-03-01T10:00:00.000Z' }),
    ];
    const ledger = readLedger(entries, '2026-04-01T00:00:00.000Z');
    expect(ledger.balancePoints).toBe(3);
    expect(ledger.dueExpiries).toEqual([{ lotId: '4', points: 3, expiresAt: '2026-03-01T10:00:00.000Z' }]);
  });

  it('adds months keeping the last day of a shorter month', () => {
    expect(addMonths('2026-01-31T15:00:00.000Z', 1)).toBe('2026-02-28T15:00:00.000Z');
    expect(addMonths('2026-05-10T15:00:00.000Z', 12)).toBe('2027-05-10T15:00:00.000Z');
  });
});

describe('what the owner types', () => {
  it('accepts the default settings and refuses a point worth more than it costs', () => {
    expect(settingsProblem(DEFAULT_CLUB_SETTINGS)).toBeNull();
    expect(settingsProblem({ ...DEFAULT_CLUB_SETTINGS, pointValueCents: 20_000 })).toMatch(/no puede valer más/);
    expect(settingsProblem({ ...DEFAULT_CLUB_SETTINGS, expiryMonths: -1 })).toMatch(/vencen/);
  });

  it('checks a price list', () => {
    expect(priceListProblem({ name: 'Maestros', discountBp: 800, specialPrices: [] })).toBeNull();
    expect(priceListProblem({ name: ' ', discountBp: 800, specialPrices: [] })).toMatch(/nombre/);
    expect(priceListProblem({ name: 'Mayoreo', discountBp: 9_500, specialPrices: [] })).toMatch(/descuento/);
    const twice = [
      { productId: 'a', unitPriceE4: 100 },
      { productId: 'a', unitPriceE4: 200 },
    ];
    expect(priceListProblem({ name: 'Mayoreo', discountBp: 0, specialPrices: twice })).toMatch(/dos veces/);
  });
});
