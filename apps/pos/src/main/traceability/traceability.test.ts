import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { allocateFefo, type LotBalance } from '../../shared/traceability';
import { CashSessionStore } from '../cash/cash-session-store';
import { PendingSales } from '../checkout/pending-sales';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { traceShare } from '../purchasing/fast-receiving-service';
import { ReturnStore } from '../returns/return-store';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { localDayOf } from '../reports/period';
import { uuidV7 } from '../uuid-v7';
import { TraceabilityBook } from './traceability-book';

const TENANT = 'tenant-a';
const OWNER: UserSummary = { id: uuidV7(), name: 'Dueña', role: 'owner' };

let directory: string;
let store: LocalStore;
let sales: SaleStore;
let book: TraceabilityBook;
let pendingSales: PendingSales;
let cashSessionId: string;
let audited: string[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'traceability-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  sales = new SaleStore(store, TENANT);
  cashSessionId = new CashSessionStore(store, TENANT).open(uuidV7(), 0);
  audited = [];
  book = new TraceabilityBook(store, TENANT, {
    auth: { currentUser: () => OWNER },
    audit: { record: (entry) => audited.push(entry.action) },
    gate: { authorize: (request) => (request.user.role === 'owner' ? { ownerId: request.user.id } : { status: 'authorization_required' }) },
  });
  pendingSales = new PendingSales(new ProductCatalog(store, TENANT), sales, () => ({ cashierId: OWNER.id, cashSessionId }), null, null, null, null, book);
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

/** A product of $10.00 with VAT, followed as asked. */
function addProduct(name: string, tracking: 'none' | 'lot' | 'serial', ageRestricted = false, unit = 'piece'): string {
  const id = uuidV7();
  store.transaction((connection) => {
    connection
      .prepare(
        `INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, stock_tracking, age_restricted)
         VALUES (?, ?, ?, ?, 100000, 'rate', 1600, ?, ?)`,
      )
      .run(id, TENANT, name, unit, tracking, ageRestricted ? 1 : 0);
  });
  return id;
}

/** Goods that arrive with their lots or serials, as a receipt posts them. */
function receive(productId: string, quantityMilli: number, lots: { code: string; expiresOn: string | null; quantityMilli: number }[] = [], serials: string[] = []): void {
  const lineId = uuidV7();
  store.transaction(() => {
    new StockStore(store, TENANT).postWithinTransaction([{ productId, type: 'purchase', quantityMilli, source: 'purchase_receipt_line', sourceId: lineId }]);
    book.receiveWithinTransaction(lineId, productId, lots, serials, new Date().toISOString());
  });
}

function sell(lines: Parameters<PendingSales['save']>[0]['lines'], options: { ageConfirmed?: boolean } = {}): ReturnType<PendingSales['save']> {
  const totalCents = lines.reduce((sum, line) => sum + (line.quantityMilli / 1000) * 1000, 0);
  return pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines, expectedTotalCents: totalCents, ...options });
}

function complete(result: ReturnType<PendingSales['save']>): string {
  if (result.status !== 'saved') {
    throw new Error(`The sale was not saved: ${result.status}`);
  }
  sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: result.sale.totalCents, reference: null }]);
  return result.sale.id;
}

function outbox(type: string): Record<string, unknown>[] {
  return (store.prepare('SELECT payload FROM sync_outbox WHERE type = ? ORDER BY device_seq').all(type) as { payload: string }[]).map((row) => JSON.parse(row.payload) as Record<string, unknown>);
}

function lastSaleLines(): Record<string, unknown>[] {
  return outbox('sale.completed').at(-1)!.lines as Record<string, unknown>[];
}

describe('lots and expiry (F4-16)', () => {
  it('sells first expired first out, skips a lot that already expired, and tells the core which lots left', () => {
    const milk = addProduct('Pegamento blanco', 'lot');
    receive(milk, 12_000, [
      { code: 'a-late', expiresOn: '2099-03-01', quantityMilli: 5000 },
      { code: 'B-EARLY', expiresOn: '2099-02-01', quantityMilli: 3000 },
      { code: 'C-GONE', expiresOn: '2020-01-01', quantityMilli: 4000 },
    ]);

    complete(sell([{ productId: milk, quantityMilli: 5000 }]));

    expect(lastSaleLines()[0]!.lots).toEqual([
      expect.objectContaining({ code: 'B-EARLY', quantityMilli: 3000, expiresOn: '2099-02-01' }),
      expect.objectContaining({ code: 'A-LATE', quantityMilli: 2000 }),
    ]);
    expect(book.lotsOf(milk).map((lot) => [lot.code, lot.quantityMilli])).toEqual([
      ['C-GONE', 4000],
      ['A-LATE', 3000],
    ]);
    expect(new StockStore(store, TENANT).levelOf(milk)).toBe(7000);
  });

  it('takes the lot the cashier chose first, then FEFO, and never stops a sale that no lot covers', () => {
    const glue = addProduct('Silicón', 'lot');
    receive(glue, 4000, [
      { code: 'L1', expiresOn: '2099-01-01', quantityMilli: 2000 },
      { code: 'L2', expiresOn: '2099-06-01', quantityMilli: 2000 },
    ]);
    const late = book.lotsOf(glue).find((lot) => lot.code === 'L2')!;

    complete(sell([{ productId: glue, quantityMilli: 5000, lotId: late.lotId }]));

    expect(lastSaleLines()[0]!.lots).toEqual([expect.objectContaining({ code: 'L2', quantityMilli: 2000 }), expect.objectContaining({ code: 'L1', quantityMilli: 2000 })]);
    expect(book.lotsOf(glue)).toEqual([]);
    expect(new StockStore(store, TENANT).levelOf(glue)).toBe(-1000);
  });

  it('refuses a lot of another product', () => {
    const glue = addProduct('Silicón', 'lot');
    const other = addProduct('Resistol', 'lot');
    receive(other, 1000, [{ code: 'X', expiresOn: null, quantityMilli: 1000 }]);

    expect(sell([{ productId: glue, quantityMilli: 1000, lotId: book.lotsOf(other)[0]!.lotId }]).status).toBe('lot_not_found');
  });

  it('puts a returned line back in the lots it came from, the last one taken first', () => {
    const glue = addProduct('Silicón', 'lot');
    receive(glue, 4000, [
      { code: 'L1', expiresOn: '2099-01-01', quantityMilli: 2000 },
      { code: 'L2', expiresOn: '2099-06-01', quantityMilli: 2000 },
    ]);
    const saleId = complete(sell([{ productId: glue, quantityMilli: 3000 }]));
    const lineId = (store.prepare('SELECT id FROM sale_line WHERE sale_id = ?').get(saleId) as { id: string }).id;

    new ReturnStore(store, TENANT).insert({
      saleId,
      cashSessionId,
      requestedBy: OWNER.id,
      authorizedBy: OWNER.id,
      reason: 'No era',
      totalCents: 1000,
      lines: [{ saleLineId: lineId, quantityMilli: 1000, refundCents: 1000 }],
      refunds: [{ method: 'cash', amountCents: 1000, reference: null }],
    });

    expect(book.lotsOf(glue).map((lot) => [lot.code, lot.quantityMilli])).toEqual([['L2', 2000]]);
    const returned = outbox('return.registered')[0]!.lines as Record<string, unknown>[];
    expect(returned[0]!.lots).toEqual([expect.objectContaining({ code: 'L2', quantityMilli: 1000 })]);
  });

  it('warns of the lots that expire within 30 days or already expired, and writes off what is left of one', () => {
    const glue = addProduct('Silicón', 'lot');
    const now = Date.parse('2027-01-10T18:00:00Z');
    receive(glue, 6000, [
      { code: 'OLD', expiresOn: '2027-01-05', quantityMilli: 2000 },
      { code: 'SOON', expiresOn: '2027-01-30', quantityMilli: 2000 },
      { code: 'FAR', expiresOn: '2027-06-30', quantityMilli: 2000 },
    ]);

    const alerts = book.expiryAlerts(now);

    expect(alerts.map((alert) => [alert.code, alert.daysLeft])).toEqual([
      ['OLD', -5],
      ['SOON', 20],
    ]);
    expect(book.writeOffLot({ lotId: alerts[0]!.lotId, quantityMilli: 3000, reason: 'Caducó' })).toEqual({ status: 'exceeds_lot', quantityMilli: 2000 });
    expect(book.writeOffLot({ lotId: alerts[0]!.lotId, quantityMilli: 2000, reason: 'Caducó' })).toEqual({ status: 'saved' });
    expect(book.expiryAlerts(now).map((alert) => alert.code)).toEqual(['SOON']);
    expect(new StockStore(store, TENANT).levelOf(glue)).toBe(4000);
    expect(outbox('stock.adjusted')[0]).toMatchObject({ movementType: 'waste', quantityMilli: -2000, lot: { code: 'OLD', expiresOn: '2027-01-05' } });
  });
});

describe('serial numbers (F4-17)', () => {
  it('asks for one serial per piece, sells it once, and follows it from the receipt to the return', () => {
    const drill = addProduct('Taladro', 'serial');
    receive(drill, 2000, [], ['sn-001', 'SN-002']);

    expect(sell([{ productId: drill, quantityMilli: 1000 }])).toEqual({ status: 'serial_required', productName: 'Taladro' });
    expect(sell([{ productId: drill, quantityMilli: 2000, serialNumbers: ['SN-001', 'sn-001 '] }]).status).toBe('serial_required');

    const saleId = complete(sell([{ productId: drill, quantityMilli: 1000, serialNumbers: [' sn-001'] }]));

    expect(lastSaleLines()[0]!.serials).toEqual(['SN-001']);
    expect(book.checkSerial(drill, 'SN-001')).toEqual({ status: 'sold' });
    expect(sell([{ productId: drill, quantityMilli: 1000, serialNumbers: ['SN-001'] }])).toEqual({ status: 'serial_unavailable', serialNumber: 'SN-001' });

    const lineId = (store.prepare('SELECT id FROM sale_line WHERE sale_id = ?').get(saleId) as { id: string }).id;
    new ReturnStore(store, TENANT).insert({
      saleId,
      cashSessionId,
      requestedBy: OWNER.id,
      authorizedBy: OWNER.id,
      reason: 'Falla',
      totalCents: 1000,
      lines: [{ saleLineId: lineId, quantityMilli: 1000, refundCents: 1000 }],
      refunds: [{ method: 'cash', amountCents: 1000, reference: null }],
    });

    expect(book.checkSerial(drill, 'SN-001')).toEqual({ status: 'available' });
    expect((outbox('return.registered')[0]!.lines as Record<string, unknown>[])[0]!.serials).toEqual(['SN-001']);
    const trace = book.traceSerial('sn-001')!;
    expect(trace.events.map((event) => [event.kind, event.saleFolio])).toEqual([
      ['receipt', null],
      ['sale', 1],
      ['return', 1],
    ]);
    expect(trace.inStock).toBe(true);
  });

  it('sells a serial the register never saw, and refuses one of another product', () => {
    const drill = addProduct('Taladro', 'serial');
    const saw = addProduct('Sierra', 'serial');
    receive(saw, 1000, [], ['SAW-1']);

    expect(book.checkSerial(drill, 'NEW-9')).toEqual({ status: 'new' });
    expect(book.checkSerial(drill, 'SAW-1')).toEqual({ status: 'other_product', productName: 'Sierra' });
    expect(sell([{ productId: drill, quantityMilli: 1000, serialNumbers: ['SAW-1'] }]).status).toBe('serial_unavailable');
    complete(sell([{ productId: drill, quantityMilli: 1000, serialNumbers: ['NEW-9'] }]));
    expect(book.checkSerial(drill, 'NEW-9')).toEqual({ status: 'sold' });
  });

  it('rejects a serial that is already in the register when goods arrive', () => {
    const drill = addProduct('Taladro', 'serial');
    receive(drill, 1000, [], ['SN-1']);

    expect(book.receiptProblem(drill, 1000, [], ['sn-1'])).toBe('duplicate_serial');
    expect(book.receiptProblem(drill, 2000, [], ['SN-2'])).toBe('serials_do_not_add_up');
  });
});

describe('age-restricted products (F4-20)', () => {
  it('asks for one confirmation per sale, keeps who gave it and sends it to the core', () => {
    const thinner = addProduct('Thinner', 'none', true);
    const nails = addProduct('Clavos', 'none');

    expect(sell([{ productId: thinner, quantityMilli: 1000 }, { productId: nails, quantityMilli: 1000 }])).toEqual({ status: 'age_confirmation_required' });
    complete(sell([{ productId: thinner, quantityMilli: 2000 }, { productId: nails, quantityMilli: 1000 }], { ageConfirmed: true }));

    expect(outbox('sale.completed')[0]!.ageCheck).toEqual({ confirmedBy: OWNER.id, confirmedAt: expect.any(String) as string });
  });

  it('leaves a sale of plain products exactly as before', () => {
    const nails = addProduct('Clavos', 'none');

    complete(sell([{ productId: nails, quantityMilli: 1000 }]));

    const sale = outbox('sale.completed')[0]!;
    expect(sale).not.toHaveProperty('ageCheck');
    expect(lastSaleLines()[0]).not.toHaveProperty('lots');
    expect(lastSaleLines()[0]).not.toHaveProperty('serials');
  });
});

describe('the controls of a product', () => {
  it('sets them with an audit entry and an operation for the core, and only follows pieces by serial', () => {
    const cable = addProduct('Cable', 'none', false, 'meter');

    expect(book.setControls({ productId: cable, tracking: 'serial', ageRestricted: false })).toEqual({ status: 'serial_needs_pieces' });
    const result = book.setControls({ productId: cable, tracking: 'lot', ageRestricted: true });

    expect(result).toMatchObject({ status: 'saved', controls: { tracking: 'lot', ageRestricted: true } });
    expect(audited).toContain('product.controls_set');
    expect(outbox('product.controls_set')[0]).toMatchObject({ productId: cable, tracking: 'lot', ageRestricted: true, authorizedBy: OWNER.id });
    expect(new ProductCatalog(store, TENANT).findById(cable)).toMatchObject({ tracking: 'lot', ageRestricted: true });
  });

  it('registers the stock already on the shelf into lots or serials, never more than is untracked', () => {
    const glue = addProduct('Silicón', 'lot');
    const drill = addProduct('Taladro', 'serial');
    receive(glue, 5000);
    receive(drill, 1000);

    expect(book.registerStock({ productId: glue, lots: [{ code: 'A', expiresOn: '2099-01-01', quantityMilli: 6000 }] })).toEqual({ status: 'exceeds_stock', untrackedMilli: 5000 });
    expect(book.registerStock({ productId: glue, lots: [{ code: 'A', expiresOn: '2099-01-01', quantityMilli: 5000 }] })).toMatchObject({ status: 'saved', controls: { untrackedMilli: 0 } });
    expect(book.registerStock({ productId: drill, serials: ['SN-9'] })).toMatchObject({ status: 'saved', controls: { serialsInStock: ['SN-9'] } });
    expect(book.registerStock({ productId: drill, serials: ['SN-9'] })).toEqual({ status: 'exceeds_stock', untrackedMilli: 0 });
    expect(new StockStore(store, TENANT).levelOf(glue)).toBe(5000);
    expect(outbox('controlled_stock.registered').map((payload) => Object.keys(payload).sort())).toEqual([
      ['authorizedBy', 'entryId', 'lots', 'productId', 'registeredBy'],
      ['authorizedBy', 'entryId', 'productId', 'registeredBy', 'serials'],
    ]);
  });

  it('keeps the ledgers of lots and serials immutable', () => {
    const glue = addProduct('Silicón', 'lot');
    receive(glue, 1000, [{ code: 'A', expiresOn: null, quantityMilli: 1000 }]);

    expect(() => store.prepare('UPDATE stock_lot_movement SET quantity_milli = 5').run()).toThrow(/never changes/u);
    expect(() => store.prepare('DELETE FROM stock_lot').run()).toThrow(/never deleted/u);
  });
});

describe('FEFO and splitting', () => {
  const lots: LotBalance[] = [
    { lotId: 'b', code: 'B', expiresOn: null, quantityMilli: 1000 },
    { lotId: 'a', code: 'A', expiresOn: '2099-01-01', quantityMilli: 1000 },
    { lotId: 'x', code: 'X', expiresOn: '2000-01-01', quantityMilli: 1000 },
  ];

  it('takes the dated lots first, the undated last, and an expired one only when chosen', () => {
    const today = localDayOf(Date.now());
    expect(allocateFefo(lots, 1500, today).map((take) => [take.code, take.quantityMilli])).toEqual([
      ['A', 1000],
      ['B', 500],
    ]);
    expect(allocateFefo(lots, 1500, today, 'x').map((take) => take.code)).toEqual(['X', 'A']);
  });

  it('splits the lots and serials of a scanned line across the lines of the order', () => {
    const line = { lots: [{ code: 'A', expiresOn: null, quantityMilli: 3000 }, { code: 'B', expiresOn: null, quantityMilli: 2000 }] };
    expect(traceShare(line, 2000, 2000)).toEqual({ lots: [{ code: 'A', expiresOn: null, quantityMilli: 1000 }, { code: 'B', expiresOn: null, quantityMilli: 1000 }] });
    expect(traceShare({ serials: ['1', '2', '3'] }, 1000, 2000)).toEqual({ serials: ['2', '3'] });
  });
});
