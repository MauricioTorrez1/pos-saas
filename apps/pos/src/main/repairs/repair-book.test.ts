import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { DEFAULT_TICKET_DESIGN } from '../../shared/register-tools';
import type { CreateRepairRequest, RepairOrder } from '../../shared/repairs';
import { AuditLog } from '../audit/audit-log';
import type { OwnerAuthorization } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { CashSessionStore } from '../cash/cash-session-store';
import { StockStore } from '../inventory/stock-store';
import { CardFolioBook } from '../local-store/card-folio-book';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { RepairBook } from './repair-book';
import { composeRepairDeliveryTicket, composeRepairTicket } from './repair-ticket';
import {
  parseChangeRepairStatusRequest,
  parseClaimWarrantyRequest,
  parseCreateRepairRequest,
  parseDeliverRepairRequest,
  parseUseRepairPartRequest,
} from './repairs-ipc';

const TENANT = 'tenant-a';
const OWNER: UserSummary = { id: '0190f0d0-0000-7000-8000-000000000001', name: 'Mauricio', role: 'owner' };
const CASHIER: UserSummary = { id: '0190f0d0-0000-7000-8000-000000000002', name: 'Ana', role: 'cashier' };

let directory: string;
let store: LocalStore;
let cash: CashSessionStore;
let audit: AuditLog;
let registerCode: string | null;
let book: RepairBook;
let stock: StockStore;
let brushes: string;
let cable: string;
let authorize: ReturnType<typeof vi.fn<(pin: string) => OwnerAuthorization>>;
let cardFolios: CardFolioBook;
let now: Date;

function newBook(): RepairBook {
  return new RepairBook(store, TENANT, {
    folioPrefix: () => 'TLAP',
    registerCode: () => registerCode,
    cash,
    audit,
    gate: new OwnerGate({ authorizeWithOwnerPin: authorize }, audit),
    catalog: new ProductCatalog(store, TENANT),
    stock,
    cardFolios,
    now: () => now,
  });
}

function addProduct(name: string, unit: 'piece' | 'meter', unitPriceE4: number, stockMilli: number): string {
  const id = uuidV7();
  store
    .prepare("INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp) VALUES (?, ?, ?, ?, ?, 'rate', 1600)")
    .run(id, TENANT, name, unit, unitPriceE4);
  stock.post([{ productId: id, type: 'opening_balance', quantityMilli: stockMilli, source: 'import', sourceId: id }]);
  return id;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'repairs-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  for (const user of [OWNER, CASHIER]) {
    store.prepare("INSERT INTO app_user (id, tenant_id, name, role, pin_hash, created_at) VALUES (?, ?, ?, ?, 'x', '2026-01-01T00:00:00.000Z')").run(user.id, TENANT, user.name, user.role);
  }
  cash = new CashSessionStore(store, TENANT);
  audit = new AuditLog(store, TENANT);
  registerCode = 'C1';
  authorize = vi.fn((pin: string): OwnerAuthorization => (pin === '1234' ? { status: 'ok', owner: OWNER } : { status: 'wrong_pin', attemptsLeft: 4 }));
  stock = new StockStore(store, TENANT);
  brushes = addProduct('Carbones para taladro', 'piece', 450_000, 10_000);
  cable = addProduct('Cable THW', 'meter', 125_000, 100_000);
  cardFolios = new CardFolioBook(store, TENANT, { businessName: () => 'Tlapalería', registerCode: () => registerCode });
  now = new Date('2026-12-24T16:00:00.000Z');
  book = newBook();
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function request(overrides: Partial<CreateRepairRequest> = {}): CreateRepairRequest {
  return {
    idempotencyKey: crypto.randomUUID(),
    customerId: null,
    customerName: '  Rosa   Martínez ',
    customerPhone: '55 1234-5678',
    device: 'Taladro Truper 1/2"',
    serialNumber: null,
    accessories: 'Maletín',
    reportedFault: 'No enciende',
    condition: null,
    estimateCents: 45_000,
    depositCents: 0,
    ...overrides,
  };
}

function receive(overrides: Partial<CreateRepairRequest> = {}, user: UserSummary = CASHIER): RepairOrder {
  const result = book.create(request(overrides), user);
  if (result.status !== 'created') {
    throw new Error(`Expected an order, got ${result.status}`);
  }
  return result.order;
}

function outbox(): { type: string; payload: Record<string, unknown> }[] {
  return new SyncOutbox(store, TENANT).pending(100).map(({ type, payload }) => ({ type, payload: payload as Record<string, unknown> }));
}

function auditActions(): string[] {
  return (store.prepare('SELECT action FROM audit_log WHERE tenant_id = ? ORDER BY occurred_at, id').all(TENANT) as { action: string }[]).map(({ action }) => action);
}

describe('receiving a device (F2-17)', () => {
  it('gives it the first folio of this register, cleans the data, and queues it for the core', () => {
    const order = receive();

    expect(order).toMatchObject({ folio: 'TLAP-RC1-00001', status: 'received', customerName: 'Rosa Martínez', customerPhone: '5512345678', receivedByName: 'Ana' });
    expect(outbox()).toEqual([
      {
        type: 'repair_order.received',
        payload: expect.objectContaining({ orderId: order.id, folio: 'TLAP-RC1-00001', customerPhone: '5512345678', depositCents: 0, cashMovementId: null }),
      },
    ]);
  });

  it('numbers the folios one after another offline and never repeats one, even after the register is connected', () => {
    registerCode = null;
    const first = receive();
    registerCode = 'C1';
    const second = receive();
    const third = receive();

    expect([first.folio, second.folio, third.folio]).toEqual(['TLAP-RT1-00001', 'TLAP-RC1-00002', 'TLAP-RC1-00003']);
    expect(book.peekFolio()).toBe('TLAP-RC1-00004');
    expect(() =>
      store
        .prepare(
          "INSERT INTO repair_order (id, tenant_id, folio, idempotency_key, customer_name, customer_phone, device, reported_fault, deposit_cents, received_by, received_at) VALUES ('x', ?, 'TLAP-RC1-00002', 'k', 'A', '5512345678', 'B', 'C', 0, 'u', 'now')",
        )
        .run(TENANT),
    ).toThrow(/UNIQUE/u);
  });

  it('returns the same order when the screen sends the same key twice', () => {
    const key = crypto.randomUUID();
    const first = receive({ idempotencyKey: key });
    const again = receive({ idempotencyKey: key });

    expect(again.id).toBe(first.id);
    expect(outbox()).toHaveLength(1);
  });

  it('brings a cash deposit into the open drawer, with the folio in the reason, so the cut counts it', () => {
    const sessionId = cash.open(CASHIER.id, 50_000);
    const order = receive({ depositCents: 20_000 });

    expect(cash.totals(cash.findOpen()!).cashInCents).toBe(20_000);
    const movement = store.prepare('SELECT id, session_id, reason FROM cash_movement WHERE tenant_id = ?').get(TENANT) as { id: string; session_id: string; reason: string };
    expect(movement).toMatchObject({ session_id: sessionId, reason: `Anticipo de reparación ${order.folio}` });
    expect(outbox().map(({ type }) => type)).toEqual(['cash_session.opened', 'cash_movement.recorded', 'repair_order.received']);
    expect(outbox()[2]!.payload).toMatchObject({ depositCents: 20_000, cashMovementId: movement.id });
  });

  it('asks to open the cash for a deposit and saves nothing meanwhile', () => {
    expect(book.create(request({ depositCents: 10_000 }), CASHIER)).toEqual({ status: 'cash_closed' });
    expect(book.list({ text: '', filter: 'all' })).toEqual([]);
  });

  it('refuses what is missing or out of range, in words', () => {
    expect(book.create(request({ customerName: ' ' }), CASHIER)).toMatchObject({ status: 'invalid', message: expect.stringContaining('nombre') });
    expect(book.create(request({ customerPhone: '1234' }), CASHIER)).toMatchObject({ status: 'invalid', message: expect.stringContaining('teléfono') });
    expect(book.create(request({ device: '' }), CASHIER)).toMatchObject({ status: 'invalid' });
    expect(book.create(request({ reportedFault: '' }), CASHIER)).toMatchObject({ status: 'invalid', message: expect.stringContaining('falla') });
    expect(book.create(request({ estimateCents: 10_000, depositCents: 20_000 }), CASHIER)).toMatchObject({ status: 'invalid', message: expect.stringContaining('anticipo') });
    expect(book.create(request({ depositCents: -1 }), CASHIER)).toMatchObject({ status: 'invalid' });
    expect(outbox()).toEqual([]);
  });
});

describe('the states of a repair (F2-19)', () => {
  it('goes the whole way with the estimate of the quote, and queues each change with the state it left', () => {
    let order = receive();
    const path = [
      ['diagnosing', null],
      ['quoted', 52_000],
      ['in_repair', null],
      ['waiting_part', null],
      ['in_repair', null],
      ['ready', null],
    ] as const;
    for (const [toStatus, estimateCents] of path) {
      const result = book.changeStatus({ orderId: order.id, fromStatus: order.status, toStatus, estimateCents, note: null }, CASHIER);
      expect(result.status, toStatus).toBe('changed');
      order = (result as { order: RepairOrder }).order;
    }

    expect(order.status).toBe('ready');
    expect(order.estimateCents).toBe(52_000);
    expect(order.history.map(({ toStatus }) => toStatus)).toEqual(['diagnosing', 'quoted', 'in_repair', 'waiting_part', 'in_repair', 'ready']);
    const changes = outbox().filter(({ type }) => type === 'repair_order.status_changed');
    expect(changes.map(({ payload }) => `${String(payload.fromStatus)}>${String(payload.toStatus)}`)).toEqual([
      'received>diagnosing',
      'diagnosing>quoted',
      'quoted>in_repair',
      'in_repair>waiting_part',
      'waiting_part>in_repair',
      'in_repair>ready',
    ]);
    expect(changes[1]!.payload.estimateCents).toBe(52_000);
    expect(changes[0]!.payload.estimateCents).toBeNull();
  });

  it('rejects a transition the table does not allow, saves nothing and writes it in the audit log', () => {
    const order = receive();
    const result = book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'delivered', estimateCents: null, note: null }, CASHIER);

    expect(result).toEqual({ status: 'invalid', message: 'Una orden «Recibido» no puede pasar a «Entregado».' });
    expect(book.get(order.id)!.history).toEqual([]);
    expect(auditActions()).toContain('repair.transition_denied');
    expect(outbox().map(({ type }) => type)).toEqual(['repair_order.received']);
  });

  it('rejects a change based on a state that is no longer the current one', () => {
    const order = receive();
    book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'diagnosing', estimateCents: null, note: null }, CASHIER);

    const stale = book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'diagnosing', estimateCents: null, note: null }, CASHIER);
    expect(stale).toMatchObject({ status: 'invalid', message: expect.stringContaining('ya está «En diagnóstico»') });
    expect(book.get(order.id)!.history).toHaveLength(1);
  });

  it('needs the estimate to quote', () => {
    let order = receive();
    order = (book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'diagnosing', estimateCents: null, note: null }, CASHIER) as { order: RepairOrder }).order;

    expect(book.changeStatus({ orderId: order.id, fromStatus: 'diagnosing', toStatus: 'quoted', estimateCents: null, note: null }, CASHIER)).toMatchObject({ status: 'invalid' });
  });

  it('lets a cashier cancel only with the PIN of an owner, and gives the deposit back in cash', () => {
    cash.open(CASHIER.id, 50_000);
    const order = receive({ depositCents: 20_000 });

    expect(book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'cancelled', estimateCents: null, note: null }, CASHIER)).toEqual({
      status: 'authorization_required',
    });
    const done = book.changeStatus({ orderId: order.id, fromStatus: 'received', toStatus: 'cancelled', estimateCents: null, note: 'Error de captura', ownerPin: '1234' }, CASHIER);

    expect(done).toMatchObject({ status: 'changed', order: { status: 'cancelled' } });
    const totals = cash.totals(cash.findOpen()!);
    expect(totals.cashInCents - totals.cashOutCents).toBe(0);
    const cancel = outbox().find(({ type, payload }) => type === 'repair_order.status_changed' && payload.toStatus === 'cancelled')!;
    expect(cancel.payload).toMatchObject({ authorizedBy: OWNER.id, cashMovementId: expect.any(String) });
    expect(book.changeStatus({ orderId: order.id, fromStatus: 'cancelled', toStatus: 'diagnosing', estimateCents: null, note: null }, OWNER)).toMatchObject({ status: 'invalid' });
  });

  it('keeps the order and its changes from being edited or removed', () => {
    const order = receive();
    expect(() => store.prepare("UPDATE repair_order SET customer_phone = '5599999999' WHERE id = ?").run(order.id)).toThrow(/never edited/u);
    expect(() => store.prepare('DELETE FROM repair_order WHERE id = ?').run(order.id)).toThrow(/never removed/u);
  });
});

/** Moves a new order through the states up to one of them, as the workshop would. */
function moveTo(target: 'in_repair' | 'ready', overrides: Partial<CreateRepairRequest> = {}): RepairOrder {
  return advance(receive(overrides), target);
}

function advance(received: RepairOrder, target: 'in_repair' | 'ready'): RepairOrder {
  let order = received;
  const path = [['diagnosing', null], ['quoted', 52_000], ['in_repair', null], ...(target === 'ready' ? [['ready', null] as const] : [])] as const;
  for (const [toStatus, estimateCents] of path) {
    order = (book.changeStatus({ orderId: order.id, fromStatus: order.status, toStatus, estimateCents, note: null }, CASHIER) as { order: RepairOrder }).order;
  }
  return order;
}

function usePart(orderId: string, productId: string, quantityMilli: number, idempotencyKey: string = crypto.randomUUID()): ReturnType<RepairBook['usePart']> {
  return book.usePart({ orderId, idempotencyKey, productId, quantityMilli }, CASHIER);
}

describe('the spare parts of a repair (F2-22)', () => {
  it('takes a part out of the stock through the ledger, keeps its price, and queues it for the core', () => {
    const order = moveTo('in_repair');

    const result = usePart(order.id, brushes, 2_000);

    expect(result).toMatchObject({ status: 'recorded', order: { parts: [{ productId: brushes, productName: 'Carbones para taladro', quantityMilli: 2_000, unitPriceE4: 450_000 }] } });
    expect(stock.levelOf(brushes)).toBe(8_000);
    const movements = store.prepare("SELECT type, quantity_milli, source FROM stock_movement WHERE product_id = ? AND type = 'repair_part'").all(brushes);
    expect(movements).toEqual([{ type: 'repair_part', quantity_milli: -2_000, source: 'repair_part' }]);
    expect(outbox().filter(({ type }) => type === 'repair_order.part_used')).toEqual([
      { type: 'repair_order.part_used', payload: expect.objectContaining({ orderId: order.id, productId: brushes, quantityMilli: 2_000, unit: 'piece', unitPriceE4: 450_000 }) },
    ]);
    expect(auditActions()).toContain('repair.part_used');
  });

  it('measures what is sold by length and puts a part back on the shelf, never more than was used', () => {
    const order = moveTo('in_repair');
    usePart(order.id, cable, 1_500);

    expect(usePart(order.id, cable, -2_000)).toMatchObject({ status: 'invalid', message: expect.stringContaining('No se puede regresar') });
    const back = usePart(order.id, cable, -1_500);

    expect(back).toMatchObject({ status: 'recorded' });
    expect(stock.levelOf(cable)).toBe(100_000);
    expect((back as { order: RepairOrder }).order.parts.map(({ quantityMilli }) => quantityMilli)).toEqual([1_500, -1_500]);
    expect(auditActions()).toContain('repair.part_returned');
  });

  it('does not take the stock out twice when the screen sends the same part again', () => {
    const order = moveTo('in_repair');
    const key = crypto.randomUUID();

    usePart(order.id, brushes, 1_000, key);
    usePart(order.id, brushes, 1_000, key);

    expect(stock.levelOf(brushes)).toBe(9_000);
    expect(book.get(order.id)!.parts).toHaveLength(1);
  });

  it('only takes parts while the device is being repaired, of a product of the catalog, and in whole pieces', () => {
    const received = receive();
    expect(usePart(received.id, brushes, 1_000)).toMatchObject({ status: 'invalid', message: expect.stringContaining('En reparación') });
    const order = moveTo('in_repair');
    expect(usePart(order.id, uuidV7(), 1_000)).toMatchObject({ status: 'invalid', message: 'Esa refacción no está en el catálogo.' });
    expect(usePart(order.id, brushes, 1_500)).toMatchObject({ status: 'invalid', message: expect.stringContaining('piezas completas') });
    expect(usePart(order.id, brushes, 0)).toMatchObject({ status: 'invalid' });
    expect(stock.levelOf(brushes)).toBe(10_000);
  });

  it('keeps the parts from being edited or removed', () => {
    const order = moveTo('in_repair');
    usePart(order.id, brushes, 1_000);
    expect(() => store.prepare('UPDATE repair_part SET quantity_milli = 5000').run()).toThrow(/never edited/u);
    expect(() => store.prepare('DELETE FROM repair_part').run()).toThrow(/never removed/u);
  });
});

describe('the delivery of a repair (F2-23)', () => {
  it('charges the total less the deposit in cash, starts the warranty today, and sends the delivery with the change', () => {
    cash.open(CASHIER.id, 50_000);
    const session = cash.findOpen()!;
    const order = moveTo('ready', { depositCents: 20_000 });

    const result = book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: 'Se llevó el maletín' }, CASHIER);

    expect(result).toMatchObject({
      status: 'delivered',
      order: { status: 'delivered', delivery: { totalCents: 52_000, depositCents: 20_000, balanceCents: 32_000, warrantyDays: 30, warrantyUntil: '2027-01-23', deliveredByName: 'Ana' } },
    });
    const totals = cash.totals(cash.findOpen()!);
    expect(totals.cashInCents).toBe(52_000);
    const movements = store.prepare("SELECT reason FROM cash_movement WHERE session_id = ? AND kind = 'in' ORDER BY rowid").all(session.id) as { reason: string }[];
    expect(movements.map(({ reason }) => reason)).toEqual(['Anticipo de reparación TLAP-RC1-00001', 'Cobro de reparación TLAP-RC1-00001']);
    const delivered = outbox().find(({ type, payload }) => type === 'repair_order.status_changed' && payload.toStatus === 'delivered')!;
    expect(delivered.payload).toMatchObject({
      fromStatus: 'ready',
      cashMovementId: null,
      note: 'Se llevó el maletín',
      delivery: { totalCents: 52_000, depositCents: 20_000, balanceCents: 32_000, cashMovementId: expect.any(String), warrantyDays: 30, warrantyUntil: '2027-01-23' },
    });
    expect(auditActions()).toContain('repair.delivered');
  });

  it('charges nothing more when the deposit covers the total, and gives no warranty for zero days', () => {
    cash.open(CASHIER.id, 50_000);
    const order = moveTo('ready', { depositCents: 45_000 });

    const result = book.deliver({ orderId: order.id, totalCents: 45_000, warrantyDays: 0, note: null }, CASHIER);

    expect(result).toMatchObject({ status: 'delivered', order: { delivery: { balanceCents: 0, warrantyUntil: null } } });
    expect(cash.totals(cash.findOpen()!).cashInCents).toBe(45_000);
  });

  it('asks to open the drawer for a balance, and refuses a total below the deposit or a warranty past a year', () => {
    const order = moveTo('ready');
    expect(book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER)).toEqual({ status: 'cash_closed' });
    cash.open(CASHIER.id, 50_000);
    const withDeposit = moveTo('ready', { depositCents: 20_000 });
    expect(book.deliver({ orderId: withDeposit.id, totalCents: 10_000, warrantyDays: 30, note: null }, CASHIER)).toMatchObject({ status: 'invalid', message: expect.stringContaining('anticipo') });
    expect(book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 366, note: null }, CASHIER)).toMatchObject({ status: 'invalid' });
    expect(book.get(order.id)!.status).toBe('ready');
  });

  it('only delivers a ready order, once, and never through a plain change of state', () => {
    cash.open(CASHIER.id, 50_000);
    const inRepair = moveTo('in_repair');
    expect(book.deliver({ orderId: inRepair.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER)).toMatchObject({ status: 'invalid' });
    const order = moveTo('ready');
    expect(book.changeStatus({ orderId: order.id, fromStatus: 'ready', toStatus: 'delivered', estimateCents: null, note: null }, CASHIER)).toMatchObject({
      status: 'invalid',
      message: 'Entrega el equipo con su cobro y su garantía.',
    });
    book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER);
    expect(book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER)).toMatchObject({ status: 'invalid' });
    expect(cash.totals(cash.findOpen()!).cashInCents).toBe(52_000);
    expect(() => store.prepare('UPDATE repair_delivery SET total_cents = 0').run()).toThrow(/never edited/u);
  });

  it('prints the delivery with its parts, what was charged and the warranty, and counts its copies apart from the reception', () => {
    cash.open(CASHIER.id, 50_000);
    let order = moveTo('in_repair', { depositCents: 20_000 });
    usePart(order.id, brushes, 2_000);
    order = (book.changeStatus({ orderId: order.id, fromStatus: 'in_repair', toStatus: 'ready', estimateCents: null, note: null }, CASHIER) as { order: RepairOrder }).order;
    book.recordPrint(order.id, CASHIER.id);
    order = (book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER) as { order: RepairOrder }).order;

    const lines = composeRepairDeliveryTicket(order, order.delivery!, 'Tlapalería', DEFAULT_TICKET_DESIGN, false).map(({ text }) => text);

    expect(lines).toEqual(expect.arrayContaining(['ENTREGA DE REPARACIÓN', 'TLAP-RC1-00001', 'Refacciones', '2 pza Carbones para taladro', 'Presente este comprobante']));
    expect(lines.some((text) => text.startsWith('Cobrado') && text.endsWith('$320.00'))).toBe(true);
    expect(lines.some((text) => text.startsWith('Garantía 30 días, hasta'))).toBe(true);
    expect(order.timesPrinted).toBe(0);
    expect(book.recordPrint(order.id, CASHIER.id)).toMatchObject({ isReprint: false });
  });
});

describe('paying the balance by card or transfer (F2-23b)', () => {
  it('pays part in cash and part by card, gives the card the next local folio of the sales, and the cut expects the card', () => {
    cash.open(CASHIER.id, 50_000);
    const order = moveTo('ready', { depositCents: 20_000 });

    const result = book.deliver(
      { orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null, payment: { cashReceivedCents: 20_000, transfers: [], cards: [{ amountCents: 22_000, reference: ' A48291 ' }] } },
      CASHIER,
    );

    expect(result).toMatchObject({ status: 'delivered', changeCents: 10_000, cardFolios: ['TLAPC10000001'] });
    const delivered = (result as { order: RepairOrder }).order;
    expect(delivered.delivery!.payments).toEqual([
      { id: expect.any(String), method: 'cash', amountCents: 10_000, reference: null, localFolio: null },
      { id: expect.any(String), method: 'card_manual', amountCents: 22_000, reference: 'A48291', localFolio: 'TLAPC10000001' },
    ]);
    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashInCents: 30_000, cardSalesCents: 22_000, transferSalesCents: 0 });
    expect(cardFolios.peek()).toBe('TLAPC10000002');
    const queued = outbox().find(({ payload }) => payload.toStatus === 'delivered')!.payload as {
      delivery: { cashMovementId: string; payments: { method: string; cashMovementId: string | null }[] };
    };
    expect(queued.delivery.payments.map(({ method }) => method)).toEqual(['cash', 'card_manual']);
    expect(queued.delivery.payments[0]!.cashMovementId).toBe(queued.delivery.cashMovementId);
    expect(queued.delivery.payments[1]!.cashMovementId).toBeNull();
  });

  it('pays everything by transfer without a cash entry, but still with the drawer open, and prints how it was paid', () => {
    const order = moveTo('ready');
    const byTransfer = { cashReceivedCents: 0, transfers: [{ amountCents: 52_000, reference: 'SPEI-778812' }], cards: [] };
    expect(book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null, payment: byTransfer }, CASHIER)).toEqual({ status: 'cash_closed' });
    cash.open(CASHIER.id, 50_000);

    const result = book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null, payment: byTransfer }, CASHIER) as { order: RepairOrder };

    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashInCents: 0, transferSalesCents: 52_000 });
    const queued = outbox().find(({ payload }) => payload.toStatus === 'delivered')!.payload as { delivery: { cashMovementId: string | null } };
    expect(queued.delivery.cashMovementId).toBeNull();
    const lines = composeRepairDeliveryTicket(result.order, result.order.delivery!, 'Tlapalería', DEFAULT_TICKET_DESIGN, false).map(({ text }) => text);
    expect(lines.some((text) => text.startsWith('  Transferencia') && text.endsWith('$520.00'))).toBe(true);
  });

  it('prints the local folio of a card under its payment', () => {
    cash.open(CASHIER.id, 50_000);
    const order = moveTo('ready');
    const result = book.deliver(
      { orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null, payment: { cashReceivedCents: 0, transfers: [], cards: [{ amountCents: 52_000, reference: 'A1' }] } },
      CASHIER,
    ) as { order: RepairOrder };

    const lines = composeRepairDeliveryTicket(result.order, result.order.delivery!, 'Tlapalería', DEFAULT_TICKET_DESIGN, false).map(({ text }) => text);
    expect(lines).toContain('  Folio local TLAPC10000001');
  });

  it('refuses a card without its folio or with a card number, a payment that falls short, and credit, and saves nothing', () => {
    cash.open(CASHIER.id, 50_000);
    const order = moveTo('ready');
    const deliver = (payment: NonNullable<Parameters<RepairBook['deliver']>[0]['payment']>): ReturnType<RepairBook['deliver']> =>
      book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null, payment }, CASHIER);

    expect(deliver({ cashReceivedCents: 0, transfers: [], cards: [{ amountCents: 52_000, reference: ' ' }] })).toMatchObject({ status: 'invalid', message: 'Escribe el folio de la terminal.' });
    expect(deliver({ cashReceivedCents: 0, transfers: [], cards: [{ amountCents: 52_000, reference: ['4111', '1111', '1111', '1111'].join(' ') }] })).toMatchObject({
      status: 'invalid',
      message: expect.stringContaining('número de tarjeta'),
    });
    expect(deliver({ cashReceivedCents: 10_000, transfers: [], cards: [] })).toMatchObject({ status: 'invalid', message: expect.stringContaining('Faltan $420.00') });
    expect(deliver({ cashReceivedCents: 0, transfers: [{ amountCents: 52_000, reference: '' }], cards: [] })).toMatchObject({ status: 'invalid', message: expect.stringContaining('referencia') });
    expect(deliver({ cashReceivedCents: 0, transfers: [], accountCents: 52_000 })).toMatchObject({ status: 'invalid', message: expect.stringContaining('efectivo, con tarjeta') });
    expect(book.get(order.id)!.status).toBe('ready');
    expect(store.prepare('SELECT count(*) AS total FROM repair_payment').get()).toEqual({ total: 0 });
  });

  it('keeps the payments from being edited or removed', () => {
    cash.open(CASHIER.id, 50_000);
    const order = moveTo('ready');
    book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays: 30, note: null }, CASHIER);

    expect(() => store.prepare('UPDATE repair_payment SET amount_cents = 1').run()).toThrow(/never edited/u);
    expect(() => store.prepare('DELETE FROM repair_payment').run()).toThrow(/never removed/u);
  });
});

describe('a warranty claim (F2-25)', () => {
  function deliveredOrder(warrantyDays = 30): RepairOrder {
    const order = moveTo('ready');
    return (book.deliver({ orderId: order.id, totalCents: 52_000, warrantyDays, note: null }, CASHIER) as { order: RepairOrder }).order;
  }

  function claim(originalOrderId: string, overrides: Partial<Parameters<RepairBook['claimWarranty']>[0]> = {}, user: UserSummary = CASHIER): ReturnType<RepairBook['claimWarranty']> {
    return book.claimWarranty({ idempotencyKey: crypto.randomUUID(), originalOrderId, reportedFault: 'Volvió a fallar el switch', condition: null, override: false, ...overrides }, user);
  }

  beforeEach(() => {
    cash.open(CASHIER.id, 50_000);
  });

  it('opens a new order with the next folio and the data of the delivered one, linked to it and with no deposit, while the warranty is in force', () => {
    const original = deliveredOrder();
    now = new Date('2027-01-23T23:00:00.000Z');

    const result = claim(original.id);

    expect(result).toMatchObject({
      status: 'created',
      order: {
        folio: 'TLAP-RC1-00002',
        status: 'received',
        customerName: original.customerName,
        device: original.device,
        depositCents: 0,
        estimateCents: null,
        reportedFault: 'Volvió a fallar el switch',
        warrantyOf: { orderId: original.id, folio: original.folio, authorizedByName: null },
      },
    });
    const queued = outbox().filter(({ type }) => type === 'repair_order.received').at(-1)!.payload;
    expect(queued).toMatchObject({ depositCents: 0, warrantyOf: { orderId: original.id, authorizedBy: null } });
    expect(auditActions()).toContain('repair.warranty_claimed');
    expect(book.get(original.id)!.status).toBe('delivered');
  });

  it('refuses an expired warranty with its last day, and an owner opens it anyway with the PIN, written in the audit log', () => {
    const original = deliveredOrder();
    now = new Date('2027-02-10T18:00:00.000Z');

    expect(claim(original.id)).toEqual({ status: 'expired', warrantyUntil: '2027-01-23' });
    expect(claim(original.id, { override: true })).toMatchObject({ status: 'authorization_required' });
    expect(claim(original.id, { override: true, ownerPin: '9999' })).toMatchObject({ status: 'wrong_pin' });
    const opened = claim(original.id, { override: true, ownerPin: '1234' });

    expect(opened).toMatchObject({ status: 'created', order: { warrantyOf: { folio: original.folio, authorizedByName: 'Mauricio' } } });
    expect(auditActions()).toEqual(expect.arrayContaining(['repair.warranty_override_denied', 'repair.warranty_override']));
    const queued = outbox().filter(({ type }) => type === 'repair_order.received').at(-1)!.payload;
    expect(queued).toMatchObject({ warrantyOf: { orderId: original.id, authorizedBy: OWNER.id } });
  });

  it('treats a delivery without warranty as expired, and refuses an order not delivered and a second open claim', () => {
    const noWarranty = deliveredOrder(0);
    expect(claim(noWarranty.id)).toEqual({ status: 'expired', warrantyUntil: null });
    const ready = moveTo('ready');
    expect(claim(ready.id)).toMatchObject({ status: 'invalid', message: expect.stringContaining('Entregado') });
    const original = deliveredOrder();
    const first = claim(original.id) as { order: RepairOrder };
    expect(claim(original.id)).toMatchObject({ status: 'invalid', message: `Ya hay un reclamo abierto de esta garantía: ${first.order.folio}.` });
    expect(claim(noWarranty.id, { reportedFault: ' ', override: true }, OWNER)).toMatchObject({ status: 'invalid' });
  });

  it('returns the same claim when the screen sends the same key twice', () => {
    const original = deliveredOrder();
    const key = crypto.randomUUID();
    const first = claim(original.id, { idempotencyKey: key }) as { order: RepairOrder };
    expect(claim(original.id, { idempotencyKey: key })).toMatchObject({ status: 'created', order: { id: first.order.id } });
  });

  it('is delivered without a charge, prints its link, and can itself be claimed once delivered with warranty', () => {
    const original = deliveredOrder();
    const opened = (claim(original.id) as { order: RepairOrder }).order;
    const ready = advance(opened, 'ready');

    expect(book.deliver({ orderId: ready.id, totalCents: 10_000, warrantyDays: 30, note: null }, CASHIER)).toMatchObject({
      status: 'invalid',
      message: `La garantía de ${original.folio} se entrega sin cobro.`,
    });
    const delivered = book.deliver({ orderId: ready.id, totalCents: 0, warrantyDays: 30, note: null }, CASHIER) as { order: RepairOrder };
    expect(delivered.order.delivery).toMatchObject({ balanceCents: 0, payments: [] });
    const reception = composeRepairTicket(opened, 'Tlapalería', DEFAULT_TICKET_DESIGN, false).map(({ text }) => text);
    expect(reception).toEqual(expect.arrayContaining(['RECLAMO DE GARANTÍA', `Garantía de: ${original.folio}`]));
    expect(claim(delivered.order.id)).toMatchObject({ status: 'created' });
  });
});

describe('finding an order', () => {
  it('finds it by the whole folio, its number, the name without accents, the phone or the device, and hides closed orders unless asked', () => {
    const rosa = receive();
    const juan = receive({ customerName: 'Juan Pérez', customerPhone: '5598765432', device: 'Esmeril de banco' });
    book.changeStatus({ orderId: juan.id, fromStatus: 'received', toStatus: 'returned', estimateCents: null, note: null }, CASHIER);

    const folios = (text: string, filter: 'open' | 'all' = 'all'): string[] => book.list({ text, filter }).map(({ folio }) => folio);
    expect(folios('TLAP-RC1-00001')).toEqual([rosa.folio]);
    expect(folios('2')).toEqual([juan.folio]);
    expect(folios('martinez')).toEqual([rosa.folio]);
    expect(folios('9876')).toEqual([juan.folio]);
    expect(folios('esmeril')).toEqual([juan.folio]);
    expect(folios('', 'open')).toEqual([rosa.folio]);
  });
});

describe('the receipt', () => {
  it('prints the folio big, the customer, the device, the estimate and the deposit, and marks the copies after the first', () => {
    const order = receive({ serialNumber: 'TR-88231' });
    const lines = (isReprint: boolean): string[] => composeRepairTicket(order, 'Tlapalería', DEFAULT_TICKET_DESIGN, isReprint).map(({ text }) => text);

    expect(lines(false)).toEqual(expect.arrayContaining(['ORDEN DE REPARACIÓN', 'TLAP-RC1-00001', 'Serie: TR-88231', 'Conserve este comprobante']));
    expect(lines(false).some((text) => text.startsWith('Anticipo'))).toBe(true);
    expect(lines(false)).not.toContain('REIMPRESIÓN');
    expect(lines(true)).toContain('REIMPRESIÓN');
    expect(book.recordPrint(order.id, CASHIER.id)).toMatchObject({ isReprint: false });
    expect(book.recordPrint(order.id, CASHIER.id)).toMatchObject({ isReprint: true });
  });
});

describe('the bridge', () => {
  it('reads what the screen sends and refuses what is not shaped as a request', () => {
    expect(parseCreateRepairRequest({ ...request(), depositCents: undefined })).toMatchObject({ depositCents: 0 });
    expect(() => parseCreateRepairRequest({ ...request(), device: 7 })).toThrow(TypeError);
    expect(() => parseChangeRepairStatusRequest({ orderId: 'x', fromStatus: 'received', toStatus: 'lost' })).toThrow(TypeError);
    expect(parseChangeRepairStatusRequest({ orderId: 'x', fromStatus: 'received', toStatus: 'cancelled', ownerPin: '1234' })).toMatchObject({ ownerPin: '1234', estimateCents: null });
    expect(parseUseRepairPartRequest({ orderId: 'x', idempotencyKey: 'k', productId: 'p', quantityMilli: -1_500 })).toMatchObject({ quantityMilli: -1_500 });
    expect(() => parseUseRepairPartRequest({ orderId: 'x', idempotencyKey: 'k', productId: 'p', quantityMilli: 1.5 })).toThrow(TypeError);
    expect(parseDeliverRepairRequest({ orderId: 'x', totalCents: 52_000, warrantyDays: 30 })).toEqual({ orderId: 'x', totalCents: 52_000, warrantyDays: 30, note: null });
    expect(() => parseDeliverRepairRequest({ orderId: 'x', totalCents: '520', warrantyDays: 30 })).toThrow(TypeError);
    expect(parseDeliverRepairRequest({ orderId: 'x', totalCents: 52_000, warrantyDays: 30, payment: { cashReceivedCents: 0, cards: [{ amountCents: 52_000, reference: 'A1' }] } })).toMatchObject({
      payment: { cashReceivedCents: 0, transfers: [], cards: [{ amountCents: 52_000, reference: 'A1' }] },
    });
    expect(() =>
      parseDeliverRepairRequest({ orderId: 'x', totalCents: 52_000, warrantyDays: 30, payment: { cashReceivedCents: 0, cards: [{ amountCents: -1, reference: 'A1' }] } }),
    ).toThrow(TypeError);
    expect(parseClaimWarrantyRequest({ idempotencyKey: 'k', originalOrderId: 'o', reportedFault: 'Falla', override: 'yes' })).toEqual({
      idempotencyKey: 'k',
      originalOrderId: 'o',
      reportedFault: 'Falla',
      condition: null,
      override: false,
    });
  });
});
