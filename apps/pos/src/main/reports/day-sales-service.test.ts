import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { expectedCut } from '../../shared/cash';
import type { DaySalesList, DaySalesRequest } from '../../shared/day-sales';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { CashSessionStore } from '../cash/cash-session-store';
import { LocalStore } from '../local-store/local-store';
import { DashboardFixture } from './dashboard-fixtures';
import { DashboardService } from './dashboard-service';
import { DaySalesService } from './day-sales-service';

const TENANT = 'tenant-a';
const CST = '-06:00';

let directory: string;
let store: LocalStore;
let fixture: DashboardFixture;
let service: DaySalesService;
let dashboard: DashboardService;
let owner: UserSummary;
let cashier: UserSummary;
let hammer: string;
let now = new Date('2026-11-10T20:00:00.000Z');

function at(local: string): string {
  return new Date(`${local}${CST}`).toISOString();
}

function list(request: DaySalesRequest = { scope: { kind: 'day', day: '2026-11-10' } }, user: UserSummary = owner): DaySalesList {
  const result = service.list(request, user);
  if (result.status !== 'ok') {
    throw new Error(`expected a list, got ${result.status}`);
  }
  return result.list;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'day-sales-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  const auth = new AuthService(new UserStore(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  fixture = new DashboardFixture(store, TENANT);
  now = new Date('2026-11-10T20:00:00.000Z');
  const gate = new OwnerGate(auth, new AuditLog(store, TENANT));
  service = new DaySalesService(store, TENANT, gate, () => now);
  dashboard = new DashboardService(store, TENANT, gate, () => now);
  // A hammer at $116.00 with 16% VAT included.
  hammer = fixture.product('Martillo', 'piece', { costE6: 60_000_000 });
  fixture.stock(hammer, 100_000);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('«Ventas del día» (E1-68)', () => {
  it('lists both sales when one of two was cancelled, marks the cancelled one, and counts only the other', () => {
    fixture.sale({ at: at('2026-11-10T10:00:00.000'), lines: [{ productId: hammer, milli: 1_000 }], cashierId: owner.id });
    const second = fixture.sale({ at: at('2026-11-10T11:00:00.000'), lines: [{ productId: hammer, milli: 2_000 }], cashierId: cashier.id });
    fixture.cancelCharged(second, at('2026-11-10T11:05:00.000'));

    const day = list();

    expect(day.sales.map((sale) => [sale.folio, sale.status, sale.counts, sale.totalCents])).toEqual([
      ['T1-000002', 'cancelled', false, 23_200],
      ['T1-000001', 'completed', true, 11_600],
    ]);
    expect(day.sales[0]).toMatchObject({ cashierName: 'Ana', refundedCents: 23_200, payments: [{ method: 'cash', amountCents: 23_200 }] });
    expect(day.sales[0]!.lines).toEqual([{ name: 'Martillo', unit: 'piece', quantityMilli: 2_000, totalCents: 23_200, returnedMilli: 2_000 }]);
    expect(day.totals).toMatchObject({ salesCount: 1, salesCents: 11_600, cancelledCount: 1, cancelledCents: 23_200, returnsCount: 0, returnsCents: 0, netCents: 11_600 });
  });

  it('adds up the money by way of payment, less what went back by each way, and agrees with «Resumen»', () => {
    fixture.sale({ at: at('2026-11-10T09:00:00.000'), lines: [{ productId: hammer, milli: 2_000 }], pay: ['cash', 'card'] });
    const partly = fixture.sale({ at: at('2026-11-10T09:30:00.000'), lines: [{ productId: hammer, milli: 2_000 }], pay: ['transfer'] });
    fixture.saleReturn(partly, 0, 1_000, at('2026-11-10T12:00:00.000'), 11_600);
    // A sale of the day before, returned today: its refund is a return of today, as in «Resumen» and in the cut.
    const yesterday = fixture.sale({ at: at('2026-11-09T18:00:00.000'), lines: [{ productId: hammer, milli: 1_000 }] });
    fixture.saleReturn(yesterday, 0, 1_000, at('2026-11-10T13:00:00.000'), 11_600);

    const day = list();
    const summary = dashboard.summary({ period: 'day', date: '2026-11-10', topMetric: 'quantity', topLimit: 10 }, owner);

    expect(day.sales.map((sale) => sale.status)).toEqual(['returned', 'completed']);
    expect(day.totals.byMethod).toEqual([
      { method: 'cash', salesCents: 11_600, refundsCents: 23_200, netCents: -11_600 },
      { method: 'card', salesCents: 11_600, refundsCents: 0, netCents: 11_600 },
      { method: 'transfer', salesCents: 23_200, refundsCents: 0, netCents: 23_200 },
      { method: 'account', salesCents: 0, refundsCents: 0, netCents: 0 },
      { method: 'layaway', salesCents: 0, refundsCents: 0, netCents: 0 },
    ]);
    expect(day.totals).toMatchObject({ salesCount: 2, salesCents: 46_400, returnsCount: 2, returnsCents: 23_200, netCents: 23_200 });
    expect(summary.status === 'ok' && summary.summary.totals).toMatchObject({ salesCount: 2, totalCents: 46_400, returnsCents: 23_200, netCents: 23_200 });
  });

  it('marks a sale on credit with its customer, and a sale captured for a past day', () => {
    const customer = fixture.customer('Ferretería López');
    fixture.sale({ at: at('2026-11-10T10:00:00.000'), lines: [{ productId: hammer, milli: 1_000 }], pay: ['account'], customerId: customer });
    // The capture session of a past day (E1-60) carries that day; its sales take it.
    const capture = 'capture-session';
    store
      .prepare(
        "INSERT INTO cash_session (id, tenant_id, opened_by, opened_at, opening_float_cents, business_day, session_day) VALUES (?, ?, 'fixture', ?, 0, '2026-11-10', '2026-11-10')",
      )
      .run(capture, TENANT, at('2026-11-11T10:00:00.000'));
    const late = fixture.sale({
      sessionId: capture,
      at: at('2026-11-11T10:30:00.000'),
      lines: [{ productId: hammer, milli: 1_000 }],
      businessDay: '2026-11-10',
      businessAt: at('2026-11-10T08:00:00.000'),
    });

    const day = list();

    expect(day.sales.find((sale) => sale.customerName !== null)).toMatchObject({ customerName: 'Ferretería López', onCredit: true, payments: [{ method: 'account', amountCents: 11_600 }] });
    expect(day.sales.find((sale) => sale.saleId === late.saleId)).toMatchObject({ backdatedTo: '2026-11-10', countedAt: at('2026-11-10T08:00:00.000') });
    expect(day.totals.byMethod.find((row) => row.method === 'account')).toMatchObject({ salesCents: 11_600 });
  });

  it('keeps a sale cancelled on a later day in its own day, marked as cancelled, still counted as it was that day', () => {
    const sale = fixture.sale({ at: at('2026-11-10T10:00:00.000'), lines: [{ productId: hammer, milli: 1_000 }] });
    fixture.cancelCharged(sale, at('2026-11-11T09:00:00.000'));

    const day = list();

    expect(day.sales[0]).toMatchObject({ status: 'cancelled', counts: true });
    expect(day.totals).toMatchObject({ salesCount: 1, salesCents: 11_600, cancelledCount: 0, netCents: 11_600 });
  });

  it('agrees with the expected figures of the cash cut for the open session', () => {
    const session = fixture.openSession('2026-11-10T14:00:00.000Z');
    fixture.sale({ at: at('2026-11-10T09:00:00.000'), lines: [{ productId: hammer, milli: 3_000 }], pay: ['cash', 'card', 'transfer'] });
    const cancelled = fixture.sale({ at: at('2026-11-10T09:10:00.000'), lines: [{ productId: hammer, milli: 1_000 }], pay: ['card'] });
    fixture.cancelCharged(cancelled, at('2026-11-10T09:20:00.000'), 'card');
    const partly = fixture.sale({ at: at('2026-11-10T09:30:00.000'), lines: [{ productId: hammer, milli: 2_000 }] });
    fixture.saleReturn(partly, 0, 1_000, at('2026-11-10T10:00:00.000'), 11_600);

    const totals = list({ scope: { kind: 'session' } }).totals;
    const cut = expectedCut(new CashSessionStore(store, TENANT).totals({ id: session, openingFloatCents: 0 } as Parameters<CashSessionStore['totals']>[0]));

    const net = (method: string): number => totals.byMethod.find((row) => row.method === method)!.netCents;
    expect({ cashCents: net('cash'), cardCents: net('card'), transferCents: net('transfer') }).toEqual(cut);
    expect(totals).toMatchObject({ salesCount: 2, cancelledCount: 1, cancelledCents: 11_600 });
  });

  it('gives a cashier only what they charged in the open session, and every sale with the PIN of an owner', () => {
    fixture.openSession('2026-11-10T14:00:00.000Z');
    fixture.sale({ at: at('2026-11-10T09:00:00.000'), lines: [{ productId: hammer, milli: 1_000 }], cashierId: cashier.id });
    fixture.sale({ at: at('2026-11-10T09:30:00.000'), lines: [{ productId: hammer, milli: 1_000 }], cashierId: owner.id });

    expect(list({ scope: { kind: 'day', day: '2026-11-10' } }, cashier)).toMatchObject({ scope: 'shift', day: null });
    expect(list({ scope: { kind: 'day', day: '2026-11-10' } }, cashier).sales.map((sale) => sale.cashierName)).toEqual(['Ana']);
    expect(list({ scope: { kind: 'day', day: '2026-11-10' }, ownerPin: '4321' }, cashier).sales).toHaveLength(2);
    expect(service.list({ scope: { kind: 'day', day: '2026-11-10' }, ownerPin: '0000' }, cashier)).toEqual({ status: 'wrong_pin', attemptsLeft: 4 });
  });

  it('is empty for a day without sales and for the session when none is open', () => {
    expect(list().sales).toEqual([]);
    expect(list({ scope: { kind: 'session' } })).toMatchObject({ sales: [], sessionOpenedAt: null, totals: { salesCount: 0, netCents: 0 } });
  });
});
