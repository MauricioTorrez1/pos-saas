import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { formatCountFolio } from '../../shared/cycle-count';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { ProductReader } from '../products/product-reader';
import { PurchaseOrderService } from '../purchasing/purchase-order-service';
import { parseChooseProductsRequest, parseSetReorderLevelsRequest } from '../purchasing/purchasing-request';
import { SupplierService } from '../purchasing/supplier-service';
import { DashboardFixture } from '../reports/dashboard-fixtures';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { CycleCountService } from './cycle-count-service';
import { StockStore } from './stock-store';

const TENANT = 'tenant-a';

let directory: string;
let store: LocalStore;
let auth: AuthService;
let stock: StockStore;
let counts: CycleCountService;
let orders: PurchaseOrderService;
let fixture: DashboardFixture;
let owner: UserSummary;
let cashier: UserSummary;
let clockMs: number;
let hammer: string;
let nails: string;
let tape: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cycle-count-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  const audit = new AuditLog(store, TENANT);
  const catalog = new ProductCatalog(store, TENANT);
  const reader = new ProductReader(store, TENANT);
  stock = new StockStore(store, TENANT);
  clockMs = Date.now();
  counts = new CycleCountService(store, TENANT, auth, audit, stock, catalog, reader, () => new Date(clockMs));
  orders = new PurchaseOrderService(store, TENANT, auth, audit, new SupplierService(store, TENANT, auth, audit), reader, catalog);
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  fixture = new DashboardFixture(store, TENANT);
  hammer = fixture.product('Martillo', 'piece', { priceE4: 2_000_000, costE6: 120_000_000 });
  nails = fixture.product('Clavo 2 pulgadas', 'kilogram', { priceE4: 600_000, costE6: 40_000_000 });
  tape = fixture.product('Cinta métrica', 'piece', { priceE4: 900_000, costE6: 50_000_000 });
  fixture.stock(hammer, 10_000);
  fixture.stock(nails, 25_500);
  fixture.stock(tape, 4_000);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function startOf(selection: 'search' | 'abc' | 'random' | 'low_stock', text: string | null = null, size = 20): string {
  // The count starts after the opening stock was written.
  clockMs = Date.now() + 1_000;
  const started = counts.start({ selection, text, size });
  if (started.status !== 'started') {
    throw new Error('The count did not start');
  }
  return started.sheet.id;
}

describe('cycle counts (F2-16)', () => {
  it('keeps the stock when the count starts and never shows it on the sheet', () => {
    const started = counts.start({ selection: 'search', text: 'martillo', size: 20 });

    expect(started).toMatchObject({ status: 'started', sheet: { folio: 1, lines: [{ lineNumber: 1, productId: hammer, name: 'Martillo', unit: 'piece', countedMilli: null }] } });
    expect(JSON.stringify(started)).not.toContain('10000');
    expect(store.prepare('SELECT expected_milli FROM cycle_count_line').get()).toEqual({ expected_milli: 10_000 });
    expect(counts.listOpen()).toMatchObject([{ folio: 1, selection: 'search', criteria: 'martillo', lineCount: 1, countedLines: 0 }]);
  });

  it('chooses class A by what sold in the last 90 days, at random, or what is low', () => {
    const at = new Date(Date.now() - 10 * 86_400_000).toISOString();
    fixture.sale({ at, lines: [{ productId: hammer, milli: 8_000 }] });
    fixture.sale({ at, lines: [{ productId: nails, milli: 1_000 }] });
    fixture.sale({ at, lines: [{ productId: tape, milli: 1_000 }] });

    // The hammer is 160 of 175 pesos sold: more than 80 % alone.
    expect(counts.chooseProducts({ selection: 'abc', text: null, size: 20 })).toEqual([hammer]);
    expect(new Set(counts.chooseProducts({ selection: 'random', text: null, size: 2 })).size).toBe(2);
    orders.setReorderLevel({ productId: hammer, minimumMilli: 3_000, maximumMilli: 20_000 });
    expect(counts.chooseProducts({ selection: 'low_stock', text: null, size: 20 })).toEqual([hammer]);
    expect(counts.start({ selection: 'search', text: 'tornillo', size: 20 })).toEqual({ status: 'no_products' });
    expect(() => counts.chooseProducts({ selection: 'random', text: null, size: 101 })).toThrow(RangeError);
    expect(() => counts.chooseProducts({ selection: 'search', text: ' ', size: 5 })).toThrow(RangeError);
  });

  it('reviews the differences against the moment it started, with their cost, and flags what moved meanwhile', () => {
    const countId = startOf('random', null, 3);
    clockMs += 60_000;
    fixture.sale({ at: new Date(clockMs - 1_000).toISOString(), lines: [{ productId: tape, milli: 1_000 }] });
    const sheet = counts.sheet(countId)!;
    const lineOf = (productId: string): number => sheet.lines.find((line) => line.productId === productId)!.lineNumber;

    const saved = counts.save({
      countId,
      lines: [
        { lineNumber: lineOf(hammer), countedMilli: 9_000 },
        { lineNumber: lineOf(nails), countedMilli: 25_500 },
        { lineNumber: lineOf(tape), countedMilli: null },
      ],
    });

    expect(saved.status).toBe('saved');
    const review = saved.status === 'saved' ? saved.review : null;
    expect(review?.lines.find((line) => line.productId === hammer)).toMatchObject({ expectedMilli: 10_000, countedMilli: 9_000, differenceMilli: -1_000, differenceCents: -12_000, movedSinceStart: false });
    expect(review?.lines.find((line) => line.productId === nails)).toMatchObject({ differenceMilli: 0, differenceCents: 0 });
    expect(review?.lines.find((line) => line.productId === tape)).toMatchObject({ countedMilli: null, differenceMilli: 0, movedSinceStart: true });
    expect(review?.netDifferenceCents).toBe(-12_000);
    expect(counts.listOpen()[0]?.countedLines).toBe(2);
  });

  it('approves the differences as adjustments with the reason of the count, and then the count never changes', () => {
    const countId = startOf('search', 'martillo');
    counts.save({ countId, lines: [{ lineNumber: 1, countedMilli: 12_000 }] });

    expect(counts.approve({ countId })).toEqual({ status: 'approved', adjustedLines: 1, netDifferenceCents: 24_000 });
    expect(stock.levelOf(hammer)).toBe(12_000);
    const adjusted = new SyncOutbox(store, TENANT).pending(200).filter((operation) => operation.type === 'stock.adjusted');
    expect(adjusted.map((operation) => operation.payload)).toEqual([
      { movementId: expect.any(String), productId: hammer, movementType: 'adjustment', quantityMilli: 2_000, reason: `Conteo cíclico ${formatCountFolio(1)}`, userId: owner.id },
    ]);
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: adjusted.map(({ attempts: _attempts, ...operation }) => operation) })).toEqual([]);
    expect(counts.listOpen()).toEqual([]);
    expect(counts.sheet(countId)).toBeNull();
    expect(counts.approve({ countId })).toEqual({ status: 'closed' });
    expect(counts.save({ countId, lines: [{ lineNumber: 1, countedMilli: 1 }] })).toEqual({ status: 'closed' });
    expect(() => store.prepare('UPDATE cycle_count_line SET counted_milli = 1').run()).toThrow(/never changes/);
  });

  it('asks a cashier for the PIN of an owner, needs something counted, and discards without touching the stock', () => {
    const countId = startOf('search', 'martillo');
    expect(counts.approve({ countId })).toEqual({ status: 'nothing_counted' });
    counts.save({ countId, lines: [{ lineNumber: 1, countedMilli: 9_000 }] });
    auth.logout();
    auth.login(cashier.id, '5555');

    expect(counts.approve({ countId })).toEqual({ status: 'authorization_required' });
    expect(counts.approve({ countId, ownerPin: '4321' })).toMatchObject({ status: 'approved', adjustedLines: 1 });
    expect(new SyncOutbox(store, TENANT).pending(200).find((operation) => operation.type === 'stock.adjusted')?.payload).toMatchObject({ userId: cashier.id, authorizedBy: owner.id });

    const other = startOf('search', 'cinta');
    expect(counts.discard({ countId: other })).toEqual({ status: 'discarded' });
    expect(stock.levelOf(tape)).toBe(4_000);
    expect(counts.discard({ countId: other })).toEqual({ status: 'closed' });
  });

  it('refuses lines of another count and quantities out of range', () => {
    const countId = startOf('search', 'martillo');

    expect(() => counts.save({ countId, lines: [{ lineNumber: 2, countedMilli: 1 }] })).toThrow(RangeError);
    expect(() => counts.save({ countId, lines: [{ lineNumber: 1, countedMilli: -1 }] })).toThrow(RangeError);
    expect(counts.save({ countId: '019a5f2e-7c40-7b1a-9d2e-000000000000', lines: [] })).toEqual({ status: 'not_found' });
    expect(() => parseChooseProductsRequest({ selection: 'category', text: null, size: 5 })).toThrow(TypeError);
  });
});

describe('minimums and maximums in bulk (F2-16)', () => {
  it('lists the levels with the stock and the daily sales, and saves several with one approval', () => {
    fixture.sale({ at: new Date(Date.now() - 86_400_000).toISOString(), lines: [{ productId: hammer, milli: 9_000 }] });

    expect(counts.levelSheet({ selection: 'search', text: 'martillo', size: 20 })).toEqual([
      { productId: hammer, name: 'Martillo', unit: 'piece', stockMilli: 1_000, dailySalesMilli: 100, minimumMilli: null, reorderPointMilli: null, maximumMilli: null },
    ]);
    auth.logout();
    auth.login(cashier.id, '5555');
    const request = parseSetReorderLevelsRequest({
      levels: [
        { productId: hammer, minimumMilli: 2_000, reorderPointMilli: 3_000, maximumMilli: 10_000 },
        { productId: nails, minimumMilli: 5_500, reorderPointMilli: null, maximumMilli: null },
      ],
      ownerPin: '4321',
    });

    expect(orders.setReorderLevels({ ...request, ownerPin: undefined as unknown as string })).toEqual({ status: 'authorization_required' });
    expect(orders.setReorderLevels(request)).toEqual({ status: 'saved', saved: 2 });
    expect(store.prepare('SELECT product_id, minimum_milli, reorder_point_milli, maximum_milli FROM product_reorder_level ORDER BY minimum_milli').all()).toEqual([
      { product_id: hammer, minimum_milli: 2_000, reorder_point_milli: 3_000, maximum_milli: 10_000 },
      { product_id: nails, minimum_milli: 5_500, reorder_point_milli: null, maximum_milli: null },
    ]);
    expect(new SyncOutbox(store, TENANT).pending(200).filter((operation) => operation.type === 'reorder_level.set')).toHaveLength(2);
    expect(() => orders.setReorderLevels({ levels: [{ productId: hammer, minimumMilli: 5_000, reorderPointMilli: null, maximumMilli: 4_000 }], ownerPin: '4321' })).toThrow(RangeError);
    expect(orders.setReorderLevels({ levels: [{ productId: '019a5f2e-7c40-7b1a-9d2e-000000000000', minimumMilli: 1_000, reorderPointMilli: null, maximumMilli: null }], ownerPin: '4321' })).toEqual({
      status: 'product_not_found',
      productId: '019a5f2e-7c40-7b1a-9d2e-000000000000',
    });
  });
});
