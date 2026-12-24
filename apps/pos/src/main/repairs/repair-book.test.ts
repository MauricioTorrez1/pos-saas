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
import { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { RepairBook } from './repair-book';
import { composeRepairTicket } from './repair-ticket';
import { parseChangeRepairStatusRequest, parseCreateRepairRequest } from './repairs-ipc';

const TENANT = 'tenant-a';
const OWNER: UserSummary = { id: '0190f0d0-0000-7000-8000-000000000001', name: 'Mauricio', role: 'owner' };
const CASHIER: UserSummary = { id: '0190f0d0-0000-7000-8000-000000000002', name: 'Ana', role: 'cashier' };

let directory: string;
let store: LocalStore;
let cash: CashSessionStore;
let audit: AuditLog;
let registerCode: string | null;
let book: RepairBook;
let authorize: ReturnType<typeof vi.fn<(pin: string) => OwnerAuthorization>>;

function newBook(): RepairBook {
  return new RepairBook(store, TENANT, {
    folioPrefix: () => 'TLAP',
    registerCode: () => registerCode,
    cash,
    audit,
    gate: new OwnerGate({ authorizeWithOwnerPin: authorize }, audit),
    now: () => new Date('2026-12-24T16:00:00.000Z'),
  });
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
      ['delivered', null],
    ] as const;
    for (const [toStatus, estimateCents] of path) {
      const result = book.changeStatus({ orderId: order.id, fromStatus: order.status, toStatus, estimateCents, note: null }, CASHIER);
      expect(result.status, toStatus).toBe('changed');
      order = (result as { order: RepairOrder }).order;
    }

    expect(order.status).toBe('delivered');
    expect(order.estimateCents).toBe(52_000);
    expect(order.history.map(({ toStatus }) => toStatus)).toEqual(['diagnosing', 'quoted', 'in_repair', 'waiting_part', 'in_repair', 'ready', 'delivered']);
    const changes = outbox().filter(({ type }) => type === 'repair_order.status_changed');
    expect(changes.map(({ payload }) => `${String(payload.fromStatus)}>${String(payload.toStatus)}`)).toEqual([
      'received>diagnosing',
      'diagnosing>quoted',
      'quoted>in_repair',
      'in_repair>waiting_part',
      'waiting_part>in_repair',
      'in_repair>ready',
      'ready>delivered',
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
  });
});
