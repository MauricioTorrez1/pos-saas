import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { DashboardSummary } from '../../shared/dashboard-api';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { CashSessionStore, type OpenSessionRow } from '../cash/cash-session-store';
import { LocalStore } from '../local-store/local-store';
import { DashboardFixture, type SeededSaleResult } from '../reports/dashboard-fixtures';
import { DashboardService } from '../reports/dashboard-service';
import { DaySalesService } from '../reports/day-sales-service';
import { SaleDayMoves } from './sale-day-move';

const TENANT = 'tenant-a';
/** Mexico City is six hours behind UTC all year. */
const at = (local: string): string => new Date(`${local}-06:00`).toISOString();
const YESTERDAY = '2026-11-10';
const TODAY = '2026-11-11';

let directory: string;
let store: LocalStore;
let fixture: DashboardFixture;
let auth: AuthService;
let owner: UserSummary;
let cashier: UserSummary;
let moves: SaleDayMoves;
let dashboard: DashboardService;
let now: Date;
let hammer: string;

function summaryOf(day: string): DashboardSummary {
  const result = dashboard.summary({ period: 'day', date: day, topMetric: 'quantity', topLimit: 10 }, owner);
  if (result.status !== 'ok') {
    throw new Error(result.status);
  }
  return result.summary;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sale-day-move-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  fixture = new DashboardFixture(store, TENANT);
  now = new Date(at('2026-11-11T18:00:00.000'));
  const gate = new OwnerGate(auth, new AuditLog(store, TENANT));
  moves = new SaleDayMoves(store, TENANT, gate, new AuditLog(store, TENANT), { allowed: () => [TODAY, YESTERDAY, '2026-11-09'] }, () => now);
  dashboard = new DashboardService(store, TENANT, gate, () => now);
  hammer = fixture.product('Martillo', 'piece', { priceE4: 1_300_000, costE6: 60_000_000 });
  fixture.stock(hammer, 100_000);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** The real case: capturing yesterday, a cashier rang up a sale of today. */
function todaysSaleInYesterdaysCapture(): { saleId: string; sessionId: string; sale: SeededSaleResult } {
  const sessionId = fixture.backdatedSession(YESTERDAY, at('2026-11-11T09:00:00.000'));
  const sale = fixture.sale({
    at: at('2026-11-11T09:30:00.000'),
    lines: [{ productId: hammer, milli: 1_000 }],
    sessionId,
    businessDay: YESTERDAY,
    businessAt: at('2026-11-10T09:30:00.000'),
  });
  return { saleId: sale.saleId, sessionId, sale };
}

describe('the days a sale may go to (E1-74, ADR 0104)', () => {
  it('offers today and the capture window without the day the sale counts on, and says which days are cut', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();
    fixture.session(at('2026-11-09T08:00:00.000'), at('2026-11-09T20:00:00.000'));

    const options = moves.options(saleId);

    expect(options).toMatchObject({ status: 'ok', currentDay: YESTERDAY, currentDayIsCut: false, totalCents: 13_000 });
    expect(options.status === 'ok' && options.days).toEqual([
      { day: TODAY, isCut: false },
      { day: '2026-11-09', isCut: true },
    ]);
  });

  it('keeps a sale with a return on its day, and says so', () => {
    const { saleId, sale } = todaysSaleInYesterdaysCapture();
    fixture.saleReturn(sale, 0, 1_000, at('2026-11-11T09:40:00.000'), 13_000);

    expect(moves.options(saleId)).toEqual({ status: 'has_returns' });
    expect(moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, owner)).toEqual({ status: 'has_returns' });
  });

  it('does not know a sale that does not exist', () => {
    expect(moves.options('00000000-0000-7000-8000-000000000001')).toEqual({ status: 'not_found' });
  });
});

describe('moving a sale from yesterday to today (E1-74, ADR 0104)', () => {
  it('takes the sale out of yesterday and puts it on today in «Resumen», at the same time of day', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();
    expect(summaryOf(YESTERDAY).totals).toMatchObject({ salesCount: 1, totalCents: 13_000 });

    const result = moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy y se capturó en ayer' }, owner);

    expect(result).toEqual({ status: 'moved', folio: expect.any(String), fromDay: YESTERDAY, toDay: TODAY, totalCents: 13_000 });
    expect(summaryOf(YESTERDAY).totals).toMatchObject({ salesCount: 0, totalCents: 0, netCents: 0, costOfGoodsCents: 0 });
    expect(summaryOf(TODAY).totals).toMatchObject({ salesCount: 1, totalCents: 13_000, netCents: 13_000, costOfGoodsCents: 6_000 });
    expect(summaryOf(TODAY).byHour[9]).toMatchObject({ salesCount: 1, totalCents: 13_000 });
  });

  it('agrees with «Ventas del día» and the income statement of both days', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();
    moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, owner);
    const days = new DaySalesService(store, TENANT, new OwnerGate(auth, new AuditLog(store, TENANT)), () => now);

    const today = days.list({ scope: { kind: 'day', day: TODAY } }, owner);
    const yesterday = days.list({ scope: { kind: 'day', day: YESTERDAY } }, owner);

    expect(today.status === 'ok' && today.list.sales.map((sale) => [sale.saleId, sale.movedFrom])).toEqual([[saleId, YESTERDAY]]);
    expect(yesterday.status === 'ok' && yesterday.list.sales).toEqual([]);
    const statement = dashboard.statement({ period: 'day', date: TODAY }, owner);
    expect(statement.status === 'ok' && statement.statement.grossSales.amountCents).toBe(11_207);
  });

  it('never edits the sale row and keeps every move, the latest one winning', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();
    const before = store.prepare('SELECT * FROM sale WHERE id = ?').get(saleId);

    moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, owner);
    moves.move({ saleId, toDay: '2026-11-09', reason: 'Me equivoqué: era del 9' }, owner);

    expect(store.prepare('SELECT * FROM sale WHERE id = ?').get(saleId)).toEqual(before);
    expect(store.prepare('SELECT from_day AS fromDay, to_day AS toDay FROM sale_day_move WHERE sale_id = ? ORDER BY rowid').all(saleId)).toEqual([
      { fromDay: YESTERDAY, toDay: TODAY },
      { fromDay: TODAY, toDay: '2026-11-09' },
    ]);
    expect(summaryOf(TODAY).totals.salesCount).toBe(0);
    expect(summaryOf('2026-11-09').totals.salesCount).toBe(1);
    expect(() => store.prepare('DELETE FROM sale_day_move').run()).toThrow(/never deleted/u);
    expect(() => store.prepare("UPDATE sale_day_move SET to_day = '2026-11-08'").run()).toThrow(/never changes/u);
  });

  it('leaves the money in the cash session that charged it, so no expected cash and no cut changes', () => {
    const { saleId, sessionId } = todaysSaleInYesterdaysCapture();
    const cash = new CashSessionStore(store, TENANT, () => now);
    const backdated = { id: sessionId, openingFloatCents: 0 } as OpenSessionRow;
    const before = cash.totals(backdated);

    moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, owner);

    expect(cash.totals(backdated)).toEqual(before);
    expect(before.cashSalesCents).toBe(13_000);
  });

  it('moves a sale onto a day that already has its cut without touching that cut', () => {
    const cutSession = fixture.session(at('2026-11-09T08:00:00.000'), at('2026-11-09T20:00:00.000'));
    const { saleId } = todaysSaleInYesterdaysCapture();
    const options = moves.options(saleId);
    expect(options.status === 'ok' && options.days.find((day) => day.day === '2026-11-09')?.isCut).toBe(true);

    moves.move({ saleId, toDay: '2026-11-09', reason: 'Era del 9' }, owner);

    expect(summaryOf('2026-11-09').totals.totalCents).toBe(13_000);
    expect(store.prepare('SELECT count(*) AS count FROM sale WHERE cash_session_id = ?').get(cutSession)).toEqual({ count: 0 });
  });

  it('refuses a day out of the window, in the future, or the day the sale already counts on', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();

    for (const toDay of ['2026-11-12', '2026-11-01', YESTERDAY]) {
      expect(moves.move({ saleId, toDay, reason: 'Prueba' }, owner)).toEqual({ status: 'day_not_allowed' });
    }
    expect(store.prepare('SELECT count(*) AS count FROM sale_day_move').get()).toEqual({ count: 0 });
  });

  it('asks a reason', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();

    expect(() => moves.move({ saleId, toDay: TODAY, reason: '   ' }, owner)).toThrow(TypeError);
  });
});

describe('who may move a sale', () => {
  it('needs the PIN of the owner for a cashier, and writes a refusal and the move in the audit log', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();

    expect(moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, cashier)).toEqual({ status: 'authorization_required' });
    expect(moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy', ownerPin: '0000' }, cashier)).toMatchObject({ status: 'wrong_pin' });
    expect(moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy', ownerPin: '4321' }, cashier)).toMatchObject({ status: 'moved' });

    const actions = store.prepare("SELECT action, user_id AS userId FROM audit_log WHERE entity = 'sale' AND entity_id = ? ORDER BY rowid").all(saleId);
    expect(actions).toEqual([
      { action: 'sale.day_move_denied', userId: cashier.id },
      { action: 'sale.day_move_denied', userId: cashier.id },
      { action: 'sale.day_moved', userId: cashier.id },
    ]);
    expect(store.prepare('SELECT moved_by AS movedBy, authorized_by AS authorizedBy FROM sale_day_move').get()).toEqual({ movedBy: cashier.id, authorizedBy: owner.id });
  });
});

describe('the core hears of a move', () => {
  it('queues one `sale.day_moved` with the id of the move, in the same transaction', () => {
    const { saleId } = todaysSaleInYesterdaysCapture();

    moves.move({ saleId, toDay: TODAY, reason: 'Era de hoy' }, owner);

    const queued = store.prepare("SELECT payload FROM sync_outbox WHERE type = 'sale.day_moved'").all() as unknown as { payload: string }[];
    expect(queued).toHaveLength(1);
    const payload = JSON.parse(queued[0]!.payload) as Record<string, unknown>;
    const moveId = (store.prepare('SELECT id FROM sale_day_move').get() as { id: string }).id;
    expect(payload).toEqual({ moveId, saleId, fromDate: YESTERDAY, toDate: TODAY, movedBy: owner.id, authorizedBy: owner.id, reason: 'Era de hoy' });
  });
});
