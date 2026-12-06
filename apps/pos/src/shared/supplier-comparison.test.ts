import { describe, expect, it } from 'vitest';

import { GENERAL_VAT, compareCatalogItems, listCostsE6, percentText, shareBp, type CatalogItem, type ComparisonGroup } from './supplier-catalog';
import { arrangeComparison, isStaleList, localDay, savingsPerUnitE6, spreadE6, summarizeComparison, suppliersOf } from './supplier-comparison';

const EXEMPT = { factor: 'exempt', rateBp: 0 } as const;
const BORDER = { factor: 'rate', rateBp: 800 } as const;

function item(overrides: Partial<CatalogItem> & Pick<CatalogItem, 'id' | 'supplierId' | 'supplierName' | 'baseUnitCostE6' | 'baseUnitCostWithVatE6'>): CatalogItem {
  return {
    supplierCode: overrides.id,
    description: 'Artículo',
    purchaseUnit: null,
    piecesPerUnitMilli: 1000,
    listCostE6: overrides.baseUnitCostE6,
    costsIncludeVat: false,
    taxRate: GENERAL_VAT,
    productId: null,
    productName: null,
    productUnit: null,
    productBarcode: null,
    productUnitPriceE4: null,
    productCostE6: null,
    linkOrigin: null,
    listDate: '2026-11-18',
    source: 'file',
    ...overrides,
  };
}

function offer(id: string, supplier: string, product: string, withoutVatE6: number, productCostE6: number | null = null): CatalogItem {
  return item({
    id,
    supplierId: `s-${supplier}`,
    supplierName: supplier,
    baseUnitCostE6: withoutVatE6,
    baseUnitCostWithVatE6: listCostsE6(withoutVatE6, false, GENERAL_VAT).withVatE6,
    productId: `p-${product}`,
    productName: product,
    productUnit: 'piece',
    productUnitPriceE4: 200_000,
    productCostE6,
  });
}

describe('the VAT of a list cost (E1-65)', () => {
  it('adds the VAT of the product to a list written before VAT', () => {
    expect(listCostsE6(10_000_000, false, GENERAL_VAT)).toEqual({ withoutVatE6: 10_000_000, withVatE6: 11_600_000 });
    expect(listCostsE6(10_000_000, false, BORDER)).toEqual({ withoutVatE6: 10_000_000, withVatE6: 10_800_000 });
    expect(listCostsE6(10_000_000, false, EXEMPT)).toEqual({ withoutVatE6: 10_000_000, withVatE6: 10_000_000 });
  });

  it('keeps what a list written with VAT said and takes out the VAT of the product instead of 16 %', () => {
    // E1-51 stored $11.60 «con IVA» as $10.00 before VAT at 16 %.
    expect(listCostsE6(10_000_000, true, GENERAL_VAT)).toEqual({ withoutVatE6: 10_000_000, withVatE6: 11_600_000 });
    expect(listCostsE6(10_000_000, true, EXEMPT)).toEqual({ withoutVatE6: 11_600_000, withVatE6: 11_600_000 });
    // $11.60 at 8 % is $10.740741 before VAT, rounded half up to the millionth.
    expect(listCostsE6(10_000_000, true, BORDER)).toEqual({ withoutVatE6: 10_740_741, withVatE6: 11_600_000 });
  });

  it('rounds half up with integers only, also for costs a float cannot hold exactly', () => {
    // $0.000001 with 16 % is $0.00000116, which rounds to the millionth.
    expect(listCostsE6(1, false, GENERAL_VAT).withVatE6).toBe(1);
    expect(listCostsE6(3, false, GENERAL_VAT).withVatE6).toBe(3);
    expect(listCostsE6(4, false, GENERAL_VAT).withVatE6).toBe(5);
    const big = 999_999_999_999;
    expect(Number.isSafeInteger(listCostsE6(big, false, GENERAL_VAT).withVatE6)).toBe(true);
    expect(listCostsE6(big, false, GENERAL_VAT).withVatE6).toBe(1_159_999_999_999);
  });
});

describe('the shares of a comparison', () => {
  it('works out a difference as hundredths of a percent, with its sign', () => {
    expect(shareBp(1_500_000, 8_500_000)).toBe(1765);
    expect(shareBp(-580_000, 10_440_000)).toBe(-556);
    expect(shareBp(5, 0)).toBeNull();
    expect(percentText(1765)).toBe('17.7 %');
    expect(percentText(-556)).toBe('-5.6 %');
    expect(percentText(-4)).toBe('0 %');
  });
});

describe('the summary, the filters and the order of the comparator', () => {
  // Tape: today $10.00 before VAT; North sells it at $8.00, Center at $9.00. Cable: Center is cheaper, no cost today.
  // Brush: today $5.00; both ask more than that.
  const groups: ComparisonGroup[] = compareCatalogItems([
    offer('t1', 'Centro', 'Cinta', 9_000_000, 10_000_000),
    offer('t2', 'Norte', 'Cinta', 8_000_000, 10_000_000),
    offer('c1', 'Centro', 'Cable', 20_000_000),
    offer('c2', 'Norte', 'Cable', 30_000_000),
    offer('b1', 'Centro', 'Brocha', 6_000_000, 5_000_000),
    offer('b2', 'Norte', 'Brocha', 7_000_000, 5_000_000),
    item({ id: 'u1', supplierId: 's-Norte', supplierName: 'Norte', baseUnitCostE6: 1_000_000, baseUnitCostWithVatE6: 1_160_000 }),
  ]);

  it('saves against the cost of today only where the cheapest is cheaper, and spreads between suppliers', () => {
    const byName = new Map(groups.map((group) => [group.productName, group]));
    // $11.60 today against $9.28 with VAT.
    expect(savingsPerUnitE6(byName.get('Cinta')!)).toBe(2_320_000);
    expect(savingsPerUnitE6(byName.get('Brocha')!)).toBe(0);
    expect(savingsPerUnitE6(byName.get('Cable')!)).toBeNull();
    expect(spreadE6(byName.get('Cable')!)).toBe(11_600_000);
  });

  it('sums up the products, the savings and the supplier that is cheapest most often', () => {
    expect(summarizeComparison(groups)).toEqual({
      productCount: 3,
      withCurrentCostCount: 2,
      worthChangingCount: 1,
      savingsWithVatE6: 2_320_000,
      bestSupplier: { supplierId: 's-Centro', supplierName: 'Centro', cheapestCount: 2 },
    });
    expect(summarizeComparison([])).toEqual({ productCount: 0, withCurrentCostCount: 0, worthChangingCount: 0, savingsWithVatE6: 0, bestSupplier: null });
  });

  it('orders by savings, then by the gap between suppliers, with the items without a product last', () => {
    const titles = (shown: ComparisonGroup[]): (string | null)[] => shown.map((group) => group.productName);
    expect(titles(arrangeComparison(groups, { sort: 'savings', supplierId: null, onlyWorthChanging: false }))).toEqual(['Cinta', 'Brocha', 'Cable', null]);
    expect(titles(arrangeComparison(groups, { sort: 'name', supplierId: null, onlyWorthChanging: false }))).toEqual(['Brocha', 'Cable', 'Cinta', null]);
  });

  it('narrows to one supplier or to the products worth changing', () => {
    expect(arrangeComparison(groups, { sort: 'name', supplierId: 's-Centro', onlyWorthChanging: false }).map((group) => group.productName)).toEqual(['Brocha', 'Cable', 'Cinta']);
    expect(arrangeComparison(groups, { sort: 'savings', supplierId: null, onlyWorthChanging: true }).map((group) => group.productName)).toEqual(['Cinta']);
    expect(suppliersOf(groups)).toEqual([
      { supplierId: 's-Centro', supplierName: 'Centro' },
      { supplierId: 's-Norte', supplierName: 'Norte' },
    ]);
  });

  it('orders the offers of a product by their cost with VAT', () => {
    const tape = groups.find((group) => group.productName === 'Cinta')!;
    expect(tape.options.map((option) => [option.item.supplierName, option.isCheapest, option.differenceE6, option.versusCurrentE6])).toEqual([
      ['Norte', true, 0, -2_320_000],
      ['Centro', false, 1_160_000, -1_160_000],
    ]);
  });
});

describe('stale lists', () => {
  it('flags a list older than 90 days', () => {
    expect(isStaleList('2026-09-06', '2026-12-05')).toBe(false);
    expect(isStaleList('2026-09-05', '2026-12-05')).toBe(true);
    expect(isStaleList('not a day', '2026-12-05')).toBe(false);
  });

  it('writes today as the lists write their day', () => {
    expect(localDay(new Date(2026, 0, 7, 23, 30))).toBe('2026-01-07');
  });
});
