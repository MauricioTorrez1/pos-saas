import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CashSessionStore } from '../cash/cash-session-store';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { ReturnStore } from '../returns/return-store';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import type { ProductState, PullChange } from '../sync/pull-protocol';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { toTicketData } from './ticket/ticket-data';
import { PendingSales } from './pending-sales';

const TENANT = 'tenant-a';
const CASHIER = uuidV7();
const FLOUR = '0194f000-0000-7000-8000-00000000f001';
const MILK = '0194f000-0000-7000-8000-00000000f002';
const NUTELLA_JAR = '0194f000-0000-7000-8000-00000000f003';
const CREPE = '0194f000-0000-7000-8000-00000000c001';
const WAFFLE = '0194f000-0000-7000-8000-00000000c002';
const PLAIN = '0194f000-0000-7000-8000-00000000c003';
const TOPPINGS = '0194f000-0000-7000-8000-00000000b001';
const NUTELLA = '0194f000-0000-7000-8000-00000000a001';
const CHAMOY = '0194f000-0000-7000-8000-00000000a002';

const PLAIN_FIELDS = { taxFactor: 'rate', taxRateBp: 1600, barcodes: [] } as const;

let directory: string;
let store: LocalStore;
let sales: SaleStore;
let catalog: ProductCatalog;
let pendingSales: PendingSales;
let cashSessionId: string;

function product(seq: number, id: string, state: Partial<ProductState> & Pick<ProductState, 'name' | 'baseUnit' | 'unitPriceE4'>): PullChange {
  return { seq, entityType: 'product', entityId: id, deleted: false, payload: { ...PLAIN_FIELDS, ...state } };
}

function stockOf(productId: string): number {
  return new StockStore(store, TENANT).levelOf(productId);
}

function outbox(type: string): Record<string, unknown>[] {
  return (store.prepare('SELECT payload FROM sync_outbox WHERE type = ? ORDER BY device_seq').all(type) as { payload: string }[]).map(
    (row) => JSON.parse(row.payload) as Record<string, unknown>,
  );
}

function sell(lines: Parameters<PendingSales['save']>[0]['lines'], expectedTotalCents: number): { saleId: string; status: string } {
  const result = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines, expectedTotalCents });
  if (result.status !== 'saved') {
    return { saleId: '', status: result.status };
  }
  sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: result.sale.totalCents, reference: null }]);
  return { saleId: result.sale.id, status: 'saved' };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'recipes-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  sales = new SaleStore(store, TENANT);
  catalog = new ProductCatalog(store, TENANT);
  cashSessionId = new CashSessionStore(store, TENANT).open(uuidV7(), 0);
  pendingSales = new PendingSales(catalog, sales, () => ({ cashierId: CASHIER, cashSessionId }));
  const composition = { sellable: true, recipe: [], modifierGroups: [] };
  new ChangeApplier(store, TENANT).apply({
    hasMore: false,
    nextCursor: '6',
    changes: [
      product(1, FLOUR, { name: 'Harina de trigo', baseUnit: 'kilogram', unitPriceE4: 300_000, composition: { ...composition, sellable: false } }),
      product(2, MILK, { name: 'Leche entera', baseUnit: 'liter', unitPriceE4: 280_000 }),
      product(3, NUTELLA_JAR, { name: 'Nutella 3 kg', baseUnit: 'kilogram', unitPriceE4: 2_500_000 }),
      product(4, CREPE, {
        name: 'Crepa de fresa',
        baseUnit: 'piece',
        unitPriceE4: 600_000,
        composition: {
          ...composition,
          recipe: [
            { ingredientId: FLOUR, unit: 'kilogram', quantityMilli: 80 },
            { ingredientId: MILK, unit: 'liter', quantityMilli: 150 },
          ],
        },
      }),
      product(5, WAFFLE, {
        name: 'Waffle',
        baseUnit: 'piece',
        unitPriceE4: 500_000,
        composition: {
          ...composition,
          modifierGroups: [
            {
              id: TOPPINGS,
              name: 'Toppings',
              minSelections: 0,
              maxSelections: 2,
              options: [
                { id: NUTELLA, name: 'Nutella', priceCents: 1_500, ingredients: [{ ingredientId: NUTELLA_JAR, unit: 'kilogram', quantityMilli: 30 }] },
                { id: CHAMOY, name: 'Chamoy', priceCents: 0, ingredients: [] },
              ],
            },
          ],
        },
      }),
      product(6, PLAIN, { name: 'Paleta de limón', baseUnit: 'piece', unitPriceE4: 150_000 }),
    ],
  });
});

afterEach(() => {
  // Whatever a test queued for the core follows the push contract the Java core is built from (ADR 0040).
  try {
    const operations = new SyncOutbox(store, TENANT).pending(500).map(({ attempts: _attempts, ...operation }) => operation);
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('the catalog of a product with a recipe or options (F4-13, F4-14)', () => {
  it('keeps what the pull brought, and hides from the sale an ingredient that is never rung up', () => {
    expect(catalog.findById(CREPE)?.recipe).toEqual([
      { ingredientId: FLOUR, unit: 'kilogram', quantityMilli: 80 },
      { ingredientId: MILK, unit: 'liter', quantityMilli: 150 },
    ]);
    expect(catalog.findById(WAFFLE)?.modifierGroups?.[0]?.options.map((option) => option.name)).toEqual(['Nutella', 'Chamoy']);
    expect(catalog.findById(PLAIN)?.recipe).toBeUndefined();
    expect(catalog.search('harina', 10, { forSale: true })).toEqual([]);
    expect(catalog.search('harina', 10).map((found) => found.id)).toEqual([FLOUR]);
  });

  it('keeps the composition when an older core sends the product without it', () => {
    new ChangeApplier(store, TENANT).apply({ hasMore: false, nextCursor: '7', changes: [product(7, CREPE, { name: 'Crepa de fresa', baseUnit: 'piece', unitPriceE4: 650_000 })] });

    expect(catalog.findById(CREPE)?.recipe).toHaveLength(2);
    expect(catalog.findById(CREPE)?.unitPriceE4).toBe(650_000);
  });
});

describe('selling with a recipe and options (F4-13, F4-14)', () => {
  it('takes the ingredients of a crepe out of the stock instead of the crepe, and tells the core', () => {
    expect(sell([{ productId: CREPE, quantityMilli: 2_000 }], 12_000).status).toBe('saved');

    expect(stockOf(CREPE)).toBe(0);
    expect(stockOf(FLOUR)).toBe(-160);
    expect(stockOf(MILK)).toBe(-300);
    const [line] = outbox('sale.completed').at(-1)!.lines as Record<string, unknown>[];
    expect(line).toMatchObject({
      productId: CREPE,
      madeToOrder: true,
      ingredients: [
        { productId: FLOUR, unit: 'kilogram', quantityMilli: 160 },
        { productId: MILK, unit: 'liter', quantityMilli: 300 },
      ],
    });
    expect(line).not.toHaveProperty('modifiers');
  });

  it('charges the options of a waffle, takes their ingredients and the waffle itself, and prints them', () => {
    const { saleId } = sell([{ productId: WAFFLE, quantityMilli: 1_000, modifierOptionIds: [CHAMOY, NUTELLA] }], 6_500);

    expect(stockOf(WAFFLE)).toBe(-1_000);
    expect(stockOf(NUTELLA_JAR)).toBe(-30);
    const [line] = outbox('sale.completed').at(-1)!.lines as Record<string, unknown>[];
    expect(line).toMatchObject({
      unitPriceE4: 650_000,
      lineTotalCents: 6_500,
      modifiers: [
        { optionId: NUTELLA, groupName: 'Toppings', optionName: 'Nutella', priceCents: 1_500 },
        { optionId: CHAMOY, groupName: 'Toppings', optionName: 'Chamoy', priceCents: 0 },
      ],
      ingredients: [{ productId: NUTELLA_JAR, unit: 'kilogram', quantityMilli: 30 }],
    });
    expect(line).not.toHaveProperty('madeToOrder');
    const record = sales.findCompletedSale(saleId)!;
    const ticket = toTicketData('Heladería', record.sale, { folio: record.folio, completedAt: record.completedAt, payments: record.payments, changeCents: null, isReprint: true });
    expect(ticket.lines[0]!.modifiers).toEqual([
      { name: 'Nutella', priceCents: 1_500 },
      { name: 'Chamoy', priceCents: 0 },
    ]);
  });

  it('refuses options the product does not have, too many of them, and options on a plain product', () => {
    expect(sell([{ productId: WAFFLE, quantityMilli: 1_000, modifierOptionIds: [TOPPINGS] }], 5_000).status).toBe('catalog_changed');
    expect(sell([{ productId: PLAIN, quantityMilli: 1_000, modifierOptionIds: [NUTELLA] }], 1_500).status).toBe('catalog_changed');
    expect(sell([{ productId: WAFFLE, quantityMilli: 1_000, modifierOptionIds: [NUTELLA] }], 5_000).status).toBe('catalog_changed');
  });

  it('sells a plain product exactly as before', () => {
    sell([{ productId: PLAIN, quantityMilli: 3_000 }], 4_500);

    expect(stockOf(PLAIN)).toBe(-3_000);
    const [line] = outbox('sale.completed').at(-1)!.lines as Record<string, unknown>[];
    expect(Object.keys(line!)).not.toEqual(expect.arrayContaining(['madeToOrder']));
    expect(line).not.toHaveProperty('modifiers');
    expect(line).not.toHaveProperty('ingredients');
  });
});

describe('returning a product made to order (F4-13)', () => {
  it('puts back its share of the ingredients, never more than the line took over several returns', () => {
    const { saleId } = sell([{ productId: CREPE, quantityMilli: 3_000 }], 18_000);
    const returns = new ReturnStore(store, TENANT);
    const [saleLine] = returns.lines(saleId);
    const giveBack = (): void => {
      returns.insert({
        saleId,
        cashSessionId,
        requestedBy: CASHIER,
        authorizedBy: CASHIER,
        reason: 'Se quemó',
        totalCents: 6_000,
        lines: [{ saleLineId: saleLine!.id, quantityMilli: 1_000, refundCents: 6_000 }],
        refunds: [{ method: 'cash', reference: null, amountCents: 6_000 }],
      });
    };

    giveBack();
    expect(stockOf(CREPE)).toBe(0);
    expect(stockOf(FLOUR)).toBe(-160);
    giveBack();
    giveBack();

    expect(stockOf(FLOUR)).toBe(0);
    expect(stockOf(MILK)).toBe(0);
    const [returned] = outbox('return.registered').at(0)!.lines as Record<string, unknown>[];
    expect(returned!.ingredients).toEqual([
      { productId: FLOUR, unit: 'kilogram', quantityMilli: 80 },
      { productId: MILK, unit: 'liter', quantityMilli: 150 },
    ]);
  });
});
