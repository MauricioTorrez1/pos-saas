import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { DiningResult, TableCheckView } from '../../shared/dining';
import { CashSessionStore } from '../cash/cash-session-store';
import { PendingSales } from '../checkout/pending-sales';
import { RecordingPrinter } from '../hardware/fakes/recording-printer';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import type { ProductState, PullChange } from '../sync/pull-protocol';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { parseBusinessSetupResponse } from './business-setup-protocol';
import { BusinessSetupPuller } from './business-setup-puller';
import { DiningBook } from './dining-book';
import { parseAddTableLineRequest, parseSetStationPrinterRequest, parseVoidTableLineRequest } from './dining-ipc';
import { SyncTransportError } from '../sync/sync-transport';
import { businessToday } from '../../shared/prescription';

const TENANT = 'tenant-a';
const WAITER = { id: uuidV7(), name: 'Rosa', role: 'cashier' as const };
const OWNER = { id: uuidV7(), name: 'Mauricio', role: 'owner' as const };
const TACO = '0194f000-0000-7000-8000-00000000d001';
const BEER = '0194f000-0000-7000-8000-00000000d002';
const AMOXICILLIN = '0194f000-0000-7000-8000-00000000d003';
const SALSA = '0194f000-0000-7000-8000-00000000e001';
const HOT = '0194f000-0000-7000-8000-00000000e002';
const TABLE_1 = '0194f000-0000-7000-8000-00000000a001';
const TABLE_2 = '0194f000-0000-7000-8000-00000000a002';
const KITCHEN = '0194f000-0000-7000-8000-00000000b001';
const BAR = '0194f000-0000-7000-8000-00000000b002';

const PLAIN = { taxFactor: 'rate', taxRateBp: 1600, barcodes: [] } as const;

let directory: string;
let store: LocalStore;
let sales: SaleStore;
let catalog: ProductCatalog;
let book: DiningBook;
let pendingSales: PendingSales;
let ticketPrinter: RecordingPrinter;
let barPrinter: RecordingPrinter;
let user: typeof WAITER | typeof OWNER;

function product(seq: number, id: string, state: Partial<ProductState> & Pick<ProductState, 'name' | 'baseUnit' | 'unitPriceE4'>): PullChange {
  return { seq, entityType: 'product', entityId: id, deleted: false, payload: { ...PLAIN, ...state } };
}

function checkOf(result: DiningResult): TableCheckView {
  if (result.status !== 'ok' || result.check === null) {
    throw new Error(`Expected a check, got ${JSON.stringify(result)}`);
  }
  return result.check;
}

function outbox(type: string): Record<string, unknown>[] {
  return (store.prepare('SELECT payload FROM sync_outbox WHERE type = ? ORDER BY device_seq').all(type) as { payload: string }[]).map(
    (row) => JSON.parse(row.payload) as Record<string, unknown>,
  );
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dining-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  sales = new SaleStore(store, TENANT);
  catalog = new ProductCatalog(store, TENANT);
  ticketPrinter = new RecordingPrinter();
  barPrinter = new RecordingPrinter();
  user = WAITER;
  book = new DiningBook(store, TENANT, {
    catalog,
    currentUser: () => user,
    printerFor: (sharePath) => (sharePath === null ? ticketPrinter : barPrinter),
  });
  const cashSessionId = new CashSessionStore(store, TENANT).open(uuidV7(), 0);
  pendingSales = new PendingSales(catalog, sales, () => ({ cashierId: WAITER.id, cashSessionId }), null, null, null, null, null, null, book);
  new ChangeApplier(store, TENANT).apply({
    hasMore: false,
    nextCursor: '3',
    changes: [
      product(1, TACO, {
        name: 'Taco al pastor',
        baseUnit: 'piece',
        unitPriceE4: 250_000,
        composition: {
          sellable: true,
          recipe: [],
          modifierGroups: [
            {
              id: SALSA,
              name: 'Salsa',
              minSelections: 0,
              maxSelections: 1,
              options: [{ id: HOT, name: 'Picante', priceCents: 500, ingredients: [] }],
            },
          ],
        },
      }),
      product(2, BEER, { name: 'Cerveza clara', baseUnit: 'piece', unitPriceE4: 450_000 }),
      product(3, AMOXICILLIN, { name: 'Amoxicilina 500 mg', baseUnit: 'piece', unitPriceE4: 1_200_000, tracking: 'none', ageRestricted: false, prescription: 'retained' }),
    ],
  });
  book.replaceSetup({
    modules: { dining: true, pharmacy: true },
    tables: [
      { id: TABLE_1, name: '1', area: 'Terraza', seats: 4, x: 0, y: 0 },
      { id: TABLE_2, name: '2', area: null, seats: 2, x: 1, y: 0 },
    ],
    stations: [
      { id: KITCHEN, name: 'Cocina', productIds: [TACO] },
      { id: BAR, name: 'Barra', productIds: [BEER] },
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

describe('the tables of a restaurant (F4-19)', () => {
  it('opens a check on a free table only, and keeps it in the database across a restart', () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 3 }));
    expect(book.open({ tableId: TABLE_1, covers: 2 })).toEqual({ status: 'refused', reason: 'table_busy' });
    store.close();
    store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
    sales = new SaleStore(store, TENANT);
    catalog = new ProductCatalog(store, TENANT);
    book = new DiningBook(store, TENANT, { catalog, currentUser: () => user, printerFor: () => ticketPrinter });
    expect(book.overview().tables.find((table) => table.id === TABLE_1)?.check).toMatchObject({ id: check.id, covers: 3 });
  });

  it('refuses to open a table while the module is off', () => {
    book.replaceSetup({ modules: { dining: false, pharmacy: false }, tables: [], stations: [] });
    expect(book.open({ tableId: TABLE_1, covers: 2 })).toEqual({ status: 'refused', reason: 'disabled' });
    expect(book.overview().enabled).toBe(false);
  });

  it('sends one ticket per station, numbered for the day, with options and notes and without prices', async () => {
    barPrinter = new RecordingPrinter();
    user = OWNER;
    book.setStationPrinter({ stationId: BAR, sharePath: '\\\\localhost\\BARRA' });
    user = WAITER;
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 3000, modifierOptionIds: [HOT], note: 'sin cebolla' });
    book.addLine({ orderId: check.id, productId: BEER, quantityMilli: 2000, modifierOptionIds: [], note: null });
    const result = await book.sendToKitchen(check.id);
    expect(result.status).toBe('sent');
    if (result.status !== 'sent') {
      return;
    }
    expect(result.tickets).toEqual([
      { stationName: 'Cocina', number: 1, problem: null },
      { stationName: 'Barra', number: 2, problem: null },
    ]);
    const kitchen = textOf(ticketPrinter.printedBytes());
    expect(kitchen).toContain('MESA 1');
    expect(kitchen).toContain('3 Taco al pastor');
    expect(kitchen).toContain('+ Picante');
    expect(kitchen).toContain('sin cebolla');
    expect(kitchen).not.toContain('$');
    expect(textOf(barPrinter.printedBytes())).toContain('2 Cerveza clara');
    expect(result.check.lines.map((line) => line.ticketNumber)).toEqual([1, 2]);
    expect(await book.sendToKitchen(check.id)).toEqual({ status: 'refused', reason: 'nothing_to_send' });
  });

  it('keeps a ticket that did not print, and says which station failed', async () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 1000, modifierOptionIds: [], note: null });
    ticketPrinter.failNextWith(new Error('Sin papel'));
    const result = await book.sendToKitchen(check.id);
    expect(result.status === 'sent' && result.tickets[0]?.problem).toBe('Sin papel');
    expect(book.check(check.id)?.lines[0]?.ticketNumber).toBe(1);
  });

  it('removes a dish the kitchen never saw, and voids one it did with a reason and a ticket', async () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    const added = checkOf(book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 1000, modifierOptionIds: [], note: null }));
    expect(checkOf(book.removeLine({ orderId: check.id, lineId: added.lines[0]!.id })).lines).toEqual([]);
    const again = checkOf(book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 1000, modifierOptionIds: [], note: null }));
    await book.sendToKitchen(check.id);
    const sent = again.lines[0]!.id;
    expect(book.removeLine({ orderId: check.id, lineId: sent })).toEqual({ status: 'refused', reason: 'line_sent' });
    const voided = checkOf(await book.voidLine({ orderId: check.id, lineId: sent, reason: 'El cliente cambió de opinión' }));
    expect(voided.lines[0]).toMatchObject({ voided: true, voidReason: 'El cliente cambió de opinión' });
    expect(voided.pendingCents).toBe(0);
    expect(textOf(ticketPrinter.jobs.at(-1)!)).toContain('CANCELACION');
    expect(() => store.prepare('DELETE FROM table_order_line WHERE id = ?').run(sent)).toThrow(/voided, never deleted/);
  });

  it('moves a check to a free table and joins two checks', () => {
    const first = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    book.addLine({ orderId: first.id, productId: BEER, quantityMilli: 1000, modifierOptionIds: [], note: null });
    const moved = checkOf(book.move({ orderId: first.id, tableId: TABLE_2 }));
    expect(moved).toMatchObject({ tableId: TABLE_2, tableName: '2' });
    const second = checkOf(book.open({ tableId: TABLE_1, covers: 3 }));
    book.addLine({ orderId: second.id, productId: TACO, quantityMilli: 2000, modifierOptionIds: [], note: null });
    expect(book.move({ orderId: second.id, tableId: TABLE_2 })).toEqual({ status: 'refused', reason: 'table_busy' });
    const joined = checkOf(book.merge({ orderId: second.id, intoOrderId: first.id }));
    expect(joined.covers).toBe(5);
    expect(joined.lines.map((line) => line.productName)).toEqual(['Cerveza clara', 'Taco al pastor']);
    expect(book.check(second.id)).toMatchObject({ lines: [] });
    expect(book.overview().tables.find((table) => table.id === TABLE_1)?.check).toBeNull();
  });

  it('keeps the lines in the order they were added, even within the same millisecond, and a split piece after its line', () => {
    // A frozen clock gives every line, and every UUIDv7, the same millisecond; before, the random part of the ids decided
    // the order, so nine lines came out as written once in 9! tries.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T20:00:00.000Z'));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const frozen = new DiningBook(store, TENANT, { catalog, currentUser: () => user, printerFor: () => ticketPrinter });
    const check = checkOf(frozen.open({ tableId: TABLE_1, covers: 4 }));
    const notes = ['1', '2', '3', '4', '5', '6', '7', '8'];
    let last = check;
    for (const [index, note] of notes.entries()) {
      last = checkOf(frozen.addLine({ orderId: check.id, productId: index % 2 === 0 ? TACO : BEER, quantityMilli: 2000, modifierOptionIds: [], note }));
    }
    expect(last.lines.map((line) => line.note)).toEqual(notes);
    // Within one millisecond the piece a split takes out was written last, so it goes last.
    const split = checkOf(frozen.splitLine({ orderId: check.id, lineId: last.lines[0]!.id, quantityMilli: 1000 }));
    expect(split.lines.map((line) => line.note)).toEqual([...notes, '1']);
    expect(split.lines[0]!.id).toBe(last.lines[0]!.id);
  });

  it('puts the piece a split takes out right after its line when the dishes came in at different times', () => {
    let tick = Date.parse('2026-12-26T20:00:00.000Z');
    const ticking = new DiningBook(store, TENANT, { catalog, currentUser: () => user, printerFor: () => ticketPrinter, now: () => new Date((tick += 1000)) });
    const check = checkOf(ticking.open({ tableId: TABLE_1, covers: 2 }));
    ticking.addLine({ orderId: check.id, productId: TACO, quantityMilli: 2000, modifierOptionIds: [], note: 'a' });
    const both = checkOf(ticking.addLine({ orderId: check.id, productId: BEER, quantityMilli: 2000, modifierOptionIds: [], note: 'b' }));
    const split = checkOf(ticking.splitLine({ orderId: check.id, lineId: both.lines[0]!.id, quantityMilli: 1000 }));
    expect(split.lines.map((line) => `${line.note}:${line.quantityMilli}`)).toEqual(['a:1000', 'a:1000', 'b:2000']);
  });

  it('charges part of a check in a normal sale, then the rest, and closes the check by itself', () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 2000, modifierOptionIds: [HOT], note: null });
    const withBeer = checkOf(book.addLine({ orderId: check.id, productId: BEER, quantityMilli: 2000, modifierOptionIds: [], note: null }));
    const split = checkOf(book.splitLine({ orderId: check.id, lineId: withBeer.lines[1]!.id, quantityMilli: 1000 }));
    expect(split.lines.map((line) => line.quantityMilli)).toEqual([2000, 1000, 1000]);
    const beerLine = split.lines[2]!.id;

    const prepared = book.prepareCharge({ orderId: check.id, lineIds: [beerLine] });
    expect(prepared.status).toBe('ready');
    // A sale whose dishes are not the ones of the lines does not charge the check.
    expect(
      pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: TACO, quantityMilli: 1000 }], expectedTotalCents: 2500, tableCheck: { orderId: check.id, lineIds: [beerLine] } })
        .status,
    ).toBe('table_check_changed');
    const first = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: BEER, quantityMilli: 1000 }], expectedTotalCents: 4500, tableCheck: { orderId: check.id, lineIds: [beerLine] } });
    expect(first.status).toBe('saved');
    if (first.status !== 'saved') {
      return;
    }
    sales.markCompleted(first.sale.id, [{ method: 'cash', amountCents: 4500, reference: null }]);
    const afterFirst = book.check(check.id)!;
    expect(afterFirst.lines.filter((line) => line.charged).map((line) => line.id)).toEqual([beerLine]);
    expect(book.chargeable(check.id, [beerLine])).toBeNull();

    const rest = book.prepareCharge({ orderId: check.id, lineIds: [] });
    expect(rest.status === 'ready' && rest.charge.lineIds).toHaveLength(2);
    const second = pendingSales.save({
      idempotencyKey: crypto.randomUUID(),
      lines: [
        { productId: TACO, quantityMilli: 2000, modifierOptionIds: [HOT] },
        { productId: BEER, quantityMilli: 1000 },
      ],
      expectedTotalCents: 2 * 3000 + 4500,
      tableCheck: { orderId: check.id, lineIds: rest.status === 'ready' ? rest.charge.lineIds : [] },
    });
    expect(second.status).toBe('saved');
    if (second.status !== 'saved') {
      return;
    }
    sales.markCompleted(second.sale.id, [{ method: 'cash', amountCents: second.sale.totalCents, reference: null }]);
    expect(book.check(check.id)).toMatchObject({ pendingCents: 0 });
    expect(book.overview().tables.find((table) => table.id === TABLE_1)?.check).toBeNull();
    expect(outbox('sale.completed').map((sale) => sale.dining)).toEqual([
      { orderId: check.id, tableId: TABLE_1, tableName: '1', covers: 2 },
      { orderId: check.id, tableId: TABLE_1, tableName: '1', covers: 2 },
    ]);
  });

  it('closes a check with nothing to charge, but not one that still has dishes', async () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    const added = checkOf(book.addLine({ orderId: check.id, productId: TACO, quantityMilli: 1000, modifierOptionIds: [], note: null }));
    expect(book.cancel(check.id)).toEqual({ status: 'refused', reason: 'check_has_lines' });
    await book.sendToKitchen(check.id);
    await book.voidLine({ orderId: check.id, lineId: added.lines[0]!.id, reason: 'Se quemó' });
    expect(book.cancel(check.id)).toEqual({ status: 'ok', check: null });
    expect(() => store.prepare("UPDATE table_order SET covers = 4 WHERE id = ?").run(check.id)).toThrow(/no longer open/);
  });

  it('lets only an owner choose a station printer, and only a shared printer path', () => {
    expect(() => book.setStationPrinter({ stationId: BAR, sharePath: '\\\\localhost\\BARRA' })).toThrow(/owner/);
    expect(() => parseSetStationPrinterRequest({ stationId: BAR, sharePath: 'C:\\temp\\x.txt' })).toThrow(TypeError);
    expect(parseSetStationPrinterRequest({ stationId: BAR, sharePath: ' ' })).toEqual({ stationId: BAR, sharePath: null });
  });

  it('checks what the screen sends', () => {
    expect(() => parseAddTableLineRequest({ orderId: TABLE_1, productId: TACO, quantityMilli: 0, modifierOptionIds: [] })).toThrow(TypeError);
    expect(parseAddTableLineRequest({ orderId: TABLE_1, productId: TACO, quantityMilli: 1000, modifierOptionIds: [], note: '  ' }).note).toBeNull();
    expect(() => parseVoidTableLineRequest({ orderId: TABLE_1, lineId: TACO, reason: ' ' })).toThrow(/reason/);
  });
});

describe('the setup the core sends (ADR 0158)', () => {
  it('replaces the tables and keeps the name an open check had', () => {
    const check = checkOf(book.open({ tableId: TABLE_1, covers: 2 }));
    book.replaceSetup({ modules: { dining: true, pharmacy: false }, tables: [{ id: TABLE_2, name: '2', area: null, seats: 2, x: 1, y: 0 }], stations: [] });
    expect(book.overview().tables.map((table) => table.id)).toEqual([TABLE_2]);
    expect(book.check(check.id)?.tableName).toBe('1');
    expect(book.pharmacyEnabled()).toBe(false);
  });

  it('refuses an answer that does not follow the contract, and ignores a core that predates it', async () => {
    expect(() => parseBusinessSetupResponse({ modules: { dining: true }, tables: [], stations: [] })).toThrow(SyncTransportError);
    let saved = 0;
    const old = new BusinessSetupPuller({ businessSetup: () => Promise.reject(new SyncTransportError('The core answered 404', 404)) }, () => (saved += 1));
    expect(await old.pull()).toBeNull();
    const broken = new BusinessSetupPuller({ businessSetup: () => Promise.reject(new SyncTransportError('The core answered 500', 500)) }, () => (saved += 1));
    expect((await broken.pull())?.message).toContain('500');
    expect(saved).toBe(0);
  });
});

describe('the medical prescription (F4-21)', () => {
  // Ten days ago is a valid date in any time zone the test runs in, and well inside the 180 days.
  const prescription = { doctorName: 'Dra. Ana López', doctorLicense: '1234567', issuedOn: tenDaysAgo(), folio: 'R-88', retained: true };

  function tenDaysAgo(): string {
    return new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
  }

  it('takes today in the zone of the business, the one the register checks the date with', () => {
    // At 01:40 UTC it is still the day before in Mexico: a screen on UTC would offer a day the register refuses.
    expect(businessToday(new Date('2026-12-27T01:40:00Z'))).toBe('2026-12-26');
    expect(businessToday(new Date('2026-12-27T07:00:00Z'))).toBe('2026-12-27');
  });

  it('asks for it, insists on keeping it for an antibiotic, and sends it with the line', () => {
    const base = { idempotencyKey: crypto.randomUUID(), lines: [{ productId: AMOXICILLIN, quantityMilli: 1000 }], expectedTotalCents: 12_000 };
    expect(pendingSales.save(base)).toEqual({ status: 'prescription_required', retained: true });
    expect(pendingSales.save({ ...base, prescription: { ...prescription, retained: false } })).toEqual({
      status: 'prescription_invalid',
      message: 'Este medicamento se vende reteniendo la receta.',
    });
    expect(pendingSales.save({ ...base, prescription: { ...prescription, doctorLicense: '12AB' } }).status).toBe('prescription_invalid');
    const saved = pendingSales.save({ ...base, prescription: { ...prescription, doctorName: '  Dra. Ana López ' } });
    expect(saved.status).toBe('saved');
    if (saved.status !== 'saved') {
      return;
    }
    sales.markCompleted(saved.sale.id, [{ method: 'cash', amountCents: 12_000, reference: null }]);
    const [completed] = outbox('sale.completed') as { lines: Record<string, unknown>[] }[];
    expect(completed?.lines[0]?.prescription).toEqual(prescription);
    expect(() => store.prepare('UPDATE sale_line_prescription SET retained = 0').run()).toThrow(/never changes/);
  });

  it('leaves a sale without such a product as it was', () => {
    const saved = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: BEER, quantityMilli: 1000 }], expectedTotalCents: 4500 });
    expect(saved.status).toBe('saved');
    if (saved.status === 'saved') {
      sales.markCompleted(saved.sale.id, [{ method: 'cash', amountCents: 4500, reference: null }]);
    }
    const [completed] = outbox('sale.completed') as { lines: Record<string, unknown>[]; dining?: unknown }[];
    expect(completed?.lines[0]).not.toHaveProperty('prescription');
    expect(completed).not.toHaveProperty('dining');
  });
});
