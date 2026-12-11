import { describe, expect, it } from 'vitest';

import type { CatalogProduct } from '../../shared/pos-api';
import { AMOUNT_TOO_LARGE, EMPTY_SALE, lineKeyOf, saleReducer, type SaleAction, type SaleState } from './sale-state';

const HAMMER: CatalogProduct = {
  id: 'hammer',
  name: 'Martillo',
  unit: 'piece',
  unitPriceE4: 1_160_000,
  taxRate: { factor: 'rate', rateBp: 1600 },
};
const CABLE: CatalogProduct = {
  id: 'cable',
  name: 'Cable',
  unit: 'meter',
  unitPriceE4: 125_000,
  taxRate: { factor: 'rate', rateBp: 1600 },
};
const SEEDS: CatalogProduct = {
  id: 'seeds',
  name: 'Semilla',
  unit: 'piece',
  unitPriceE4: 850_000,
  taxRate: { factor: 'exempt', rateBp: 0 },
};
const PRICELESS: CatalogProduct = { ...HAMMER, id: 'priceless', unitPriceE4: Number.MAX_SAFE_INTEGER };

function apply(...actions: SaleAction[]): SaleState {
  return actions.reduce(saleReducer, EMPTY_SALE);
}

function add(product: CatalogProduct): SaleAction {
  return { type: 'add-product', product };
}

describe('saleReducer', () => {
  it('adds a product as one unit and selects it', () => {
    const sale = apply(add(HAMMER));

    expect(sale.lines).toHaveLength(1);
    expect(sale.lines[0]!.quantity).toEqual({ milli: 1000, unit: 'piece' });
    expect(sale.selectedLineKey).toBe('hammer');
    expect(sale.totals.totalCents).toBe(11600);
  });

  it('adds one more unit when the product is already in the sale', () => {
    const sale = apply(add(HAMMER), add(CABLE), add(HAMMER));

    expect(sale.lines.map((line) => line.product.id)).toEqual(['hammer', 'cable']);
    expect(sale.lines[0]!.quantity.milli).toBe(2000);
    expect(sale.selectedLineKey).toBe('hammer');
    expect(sale.totals.totalCents).toBe(23200 + 1250);
  });

  it('keeps the unchanged lines as the same objects, so the screen does not redraw them', () => {
    const before = apply(add(HAMMER), add(CABLE));

    const after = saleReducer(before, add(HAMMER));

    expect(after.lines[1]).toBe(before.lines[1]);
    expect(after.lines[0]).not.toBe(before.lines[0]);
  });

  it('groups the VAT by rate', () => {
    const { totals } = apply(add(HAMMER), add(SEEDS));

    expect(totals.taxGroups.map(({ taxRate }) => taxRate.factor)).toEqual(['rate', 'exempt']);
    expect(totals.taxCents).toBe(1600);
  });

  it('changes the quantity of the selected line', () => {
    const sale = apply(add(CABLE), { type: 'change-quantity', units: 1 });

    expect(sale.lines[0]!.quantity).toEqual({ milli: 2000, unit: 'meter' });
    expect(sale.totals.totalCents).toBe(2500);
  });

  it('does not go below one unit', () => {
    const before = apply(add(HAMMER));

    expect(saleReducer(before, { type: 'change-quantity', units: -1 })).toBe(before);
  });

  it('ignores quantity keys when nothing is selected', () => {
    expect(saleReducer(EMPTY_SALE, { type: 'change-quantity', units: 1 })).toBe(EMPTY_SALE);
  });

  it('removes the selected line and selects the one that takes its place', () => {
    const sale = apply(add(HAMMER), add(CABLE), add(SEEDS), { type: 'select', lineKey: 'cable' }, { type: 'remove-selected' });

    expect(sale.lines.map((line) => line.product.id)).toEqual(['hammer', 'seeds']);
    expect(sale.selectedLineKey).toBe('seeds');
    expect(sale.totals.totalCents).toBe(11600 + 8500);
  });

  it('selects the previous line after removing the last one', () => {
    const sale = apply(add(HAMMER), add(CABLE), { type: 'remove-selected' });

    expect(sale.selectedLineKey).toBe('hammer');
  });

  it('is back at zero after removing the only line', () => {
    const sale = apply(add(HAMMER), { type: 'remove-selected' });

    expect(sale.lines).toEqual([]);
    expect(sale.selectedLineKey).toBeNull();
    expect(sale.totals.totalCents).toBe(0);
  });

  it('ignores a removal when nothing is selected', () => {
    expect(saleReducer(EMPTY_SALE, { type: 'remove-selected' })).toBe(EMPTY_SALE);
  });

  it('moves the selection and stops at both ends', () => {
    const atLast = apply(add(HAMMER), add(CABLE));

    const atFirst = saleReducer(atLast, { type: 'move-selection', offset: -1 });

    expect(atFirst.selectedLineKey).toBe('hammer');
    expect(saleReducer(atFirst, { type: 'move-selection', offset: -1 }).selectedLineKey).toBe('hammer');
    expect(saleReducer(atLast, { type: 'move-selection', offset: 1 }).selectedLineKey).toBe('cable');
  });

  it('leaves an empty sale alone when asked to move the selection', () => {
    expect(saleReducer(EMPTY_SALE, { type: 'move-selection', offset: 1 })).toBe(EMPTY_SALE);
  });

  it('explains an amount that is too large and keeps the sale as it was', () => {
    const before = apply(add(PRICELESS));

    // At the largest price, a second unit no longer fits in the calculation of the line.
    const after = saleReducer(before, add(PRICELESS));

    expect(after.problem).toBe(AMOUNT_TOO_LARGE);
    expect(after.lines).toBe(before.lines);
    expect(after.totals).toBe(before.totals);
  });

  it('clears the problem after the next good change', () => {
    const sale = apply(add(PRICELESS), add(PRICELESS), add(CABLE));

    expect(sale.problem).toBeNull();
    expect(sale.lines).toHaveLength(2);
  });
});

describe('loading a quote (F2-07)', () => {
  it('replaces the sale with the products of the quote, each at the price it is charged at', () => {
    const sale = apply(
      { type: 'add-product', product: SEEDS },
      { type: 'load-quote', lines: [{ product: HAMMER, quantityMilli: 2000, chargedPriceE4: 1_000_000 }, { product: CABLE, quantityMilli: 3500, chargedPriceE4: CABLE.unitPriceE4 }] },
    );

    expect(sale.lines.map((line) => [line.product.id, line.quantity.milli, line.product.unitPriceE4, line.catalogPriceE4])).toEqual([
      ['hammer', 2000, 1_000_000, HAMMER.unitPriceE4],
      ['cable', 3500, CABLE.unitPriceE4, undefined],
    ]);
    expect(sale.totals.totalCents).toBe(20_000 + 4_375);
    expect(sale.selectedLineKey).toBe('hammer');
  });

  it('sets the quantity of the selected line to what was typed (E1-72)', () => {
    const sale = apply(add(HAMMER), add(CABLE), { type: 'select', lineKey: 'hammer' }, { type: 'set-quantity', quantityMilli: 12_000 });

    expect(sale.lines[0]!.quantity).toEqual({ milli: 12_000, unit: 'piece' });
    expect(sale.lines[0]!.totals.totalCents).toBe(139_200);
    expect(sale.lines[1]!.quantity.milli).toBe(1000);
  });

  it('never sets a quantity of zero, which would be a removal', () => {
    const before = apply(add(HAMMER));

    expect(saleReducer(before, { type: 'set-quantity', quantityMilli: 0 })).toBe(before);
  });

  describe('lines of a package (E1-71)', () => {
    const SCREWS: CatalogProduct = { id: 'screws', name: 'Pija 1x1', unit: 'piece', unitPriceE4: 5_000, taxRate: { factor: 'rate', rateBp: 1600 } };
    const PACKAGE = { id: 'pkg-100', name: 'Paquete de 100', unitsMilli: 100_000, hasOwnPrice: true };
    const addPackage = (): SaleAction => ({ type: 'add-product', product: { ...SCREWS, unitPriceE4: 4_500 }, packaging: PACKAGE });

    it('adds one package as 100 pieces at the price per piece of the package, apart from the loose pieces', () => {
      const sale = apply(add(SCREWS), addPackage());

      expect(sale.lines.map((line) => [lineKeyOf(line), line.quantity.milli, line.totals.totalCents])).toEqual([
        ['screws', 1_000, 50],
        ['screws#pkg-100', 100_000, 4_500],
      ]);
      expect(sale.selectedLineKey).toBe('screws#pkg-100');
    });

    it('adds another package to its own line, and + and − move one package at a time', () => {
      const sale = apply(addPackage(), addPackage(), { type: 'change-quantity', units: 1 });

      expect(sale.lines[0]!.quantity.milli).toBe(300_000);
      expect(saleReducer(sale, { type: 'change-quantity', units: -1 }).lines[0]!.quantity.milli).toBe(200_000);
      expect(apply(addPackage(), { type: 'change-quantity', units: -1 }).lines[0]!.quantity.milli).toBe(100_000);
    });

    it('never leaves part of a package', () => {
      const before = apply(addPackage());

      expect(saleReducer(before, { type: 'set-quantity', quantityMilli: 150_000 })).toBe(before);
    });

    it('keeps the own price of a package when a club list prices the sale', () => {
      const sale = apply(addPackage(), { type: 'set-list-prices', listPrices: { name: 'Maestros', prices: { screws: 4_000 } } });

      expect(sale.lines[0]!.product.unitPriceE4).toBe(4_500);
      expect(sale.lines[0]!.packaging).toEqual(PACKAGE);
    });
  });
});
