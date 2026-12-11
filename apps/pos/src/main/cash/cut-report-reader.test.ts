import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { expectedCut } from '../../shared/cash';
import type { CutReport } from '../../shared/cut-ticket';
import { MISC_PRODUCT_ID } from '../../shared/miscellaneous';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { LocalStore } from '../local-store/local-store';
import { DashboardFixture, type SeededSaleResult } from '../reports/dashboard-fixtures';
import { DashboardService } from '../reports/dashboard-service';
import { localDayOf } from '../reports/period';
import { uuidV7 } from '../uuid-v7';
import { CashService } from './cash-service';
import { CashSessionStore } from './cash-session-store';
import { CutReportReader, denominationLines, formatCutFolio, parsePriceOverride } from './cut-report-reader';

const TENANT = 'tenant-a';
const HAMMER_PRICE_E4 = 1_160_000;
const HAMMER_COST_E6 = 60_000_000;
const DISCOUNTED_PRICE_E4 = 1_044_000;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let cashStore: CashSessionStore;
let cash: CashService;
let fixture: DashboardFixture;
let dashboard: DashboardService;
let reader: CutReportReader;
let owner: UserSummary;
let hammer: string;
let cable: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cut-report-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashStore = new CashSessionStore(store, TENANT);
  cash = new CashService(cashStore, auth, new AuditLog(store, TENANT));
  fixture = new DashboardFixture(store, TENANT);
  dashboard = new DashboardService(store, TENANT, new OwnerGate(auth, new AuditLog(store, TENANT)));
  reader = new CutReportReader(store, TENANT, dashboard);
  hammer = fixture.product('Martillo', 'piece', { priceE4: HAMMER_PRICE_E4, costE6: HAMMER_COST_E6 });
  cable = fixture.product('Cable calibre 12', 'meter', { priceE4: 232_000 });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function nowIso(): string {
  return new Date().toISOString();
}

/** Writes rows whose parents (customers, layaways, supplier receipts) another module owns, without seeding them all. */
function withoutForeignKeys(work: () => void): void {
  store.prepare('PRAGMA foreign_keys = OFF').run();
  try {
    work();
  } finally {
    store.prepare('PRAGMA foreign_keys = ON').run();
  }
}

/** A return of a whole line of a sale, refunded in cash in the session. */
function refundInCash(sessionId: string, sale: SeededSaleResult, lineIndex: number, milli: number, refundCents: number): void {
  const returnId = uuidV7();
  store.transaction((connection) => {
    connection
      .prepare('INSERT INTO sale_return (id, tenant_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(returnId, TENANT, sale.saleId, sessionId, owner.id, owner.id, 'No le quedó', refundCents, nowIso());
    connection
      .prepare('INSERT INTO sale_return_line (id, tenant_id, return_id, sale_line_id, quantity_milli, refund_cents) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uuidV7(), TENANT, returnId, sale.lineIds[lineIndex]!, milli, refundCents);
    connection.prepare('INSERT INTO refund_payment (id, tenant_id, return_id, method, amount_cents, reference) VALUES (?, ?, ?, ?, ?, ?)').run(uuidV7(), TENANT, returnId, 'cash', refundCents, null);
  });
}

function cashOut(sessionId: string, amountCents: number, reason: string): string {
  let movementId = '';
  store.transaction(() => {
    movementId = cashStore.writeMovement(sessionId, 'out', amountCents, reason, owner.id, null);
  });
  return movementId;
}

/**
 * A day of the store in one session: sales by every way of payment, a discount, a «Varios», a return, a whole sale
 * cancelled, a sale cancelled before it was charged, one dropped, cash in and out, an expense, a supplier, a payment on
 * an account, and a layaway paid and given back.
 */
function busyDay(): { sessionId: string; cutId: string } {
  cash.open(50_000);
  const sessionId = cash.openSessionId()!;
  const at = nowIso();
  const first = fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 2000 }], pay: ['cash'] });
  fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 1000 }], pay: ['card'] });
  fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 1000 }], pay: ['transfer'] });
  fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 1000 }], pay: ['account'], customerId: uuidV7() });
  const discounted = fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 1000, priceE4: DISCOUNTED_PRICE_E4 }], pay: ['cash'] });
  new AuditLog(store, TENANT).record({
    userId: owner.id,
    action: 'sale.price_override',
    entity: 'sale',
    entityId: discounted.saleId,
    detail: `Martillo (${hammer}): catalog ${HAMMER_PRICE_E4}, charged ${DISCOUNTED_PRICE_E4} ten-thousandths, for this sale only`,
  });
  fixture.sale({ at, sessionId, lines: [{ productId: MISC_PRODUCT_ID, milli: 1000 }], pay: ['cash'] });
  fixture.sale({ at, sessionId, lines: [{ productId: cable, milli: 2500 }], pay: ['cash'] });
  const cancelled = fixture.sale({ at, sessionId, lines: [{ productId: hammer, milli: 1000 }], pay: ['cash'] });
  refundInCash(sessionId, cancelled, 0, 1000, cancelled.totalCents);
  refundInCash(sessionId, first, 0, 1000, 11_600);
  fixture.cancelledSale({ at, sessionId, lines: [{ productId: hammer, milli: 1000 }] });
  new AuditLog(store, TENANT).record({
    userId: owner.id,
    action: 'sale.dropped_before_payment',
    entity: 'sale',
    entityId: '00000000-0000-7000-8000-000000000000',
    detail: '2 lines, 5000 cents, dropped before it was charged',
  });
  cash.recordMovement({ kind: 'in', amountCents: 10_000, reason: 'Cambio' });
  cash.recordMovement({ kind: 'out', amountCents: 20_000, reason: 'Retiro parcial' });
  withoutForeignKeys(() => {
    const expenseMovement = cashOut(sessionId, 3000, 'Gasto: Agua');
    store
      .prepare(
        'INSERT INTO expense (id, tenant_id, concept, amount_cents, expense_day, note, paid_from_drawer, cash_movement_id, recorded_by, authorized_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)',
      )
      .run(uuidV7(), TENANT, 'Agua', 3000, localDayOf(Date.now()), null, expenseMovement, owner.id, owner.id, at);
    const supplierMovement = cashOut(sessionId, 4000, 'Pago a proveedor: Truper');
    store
      .prepare(
        'INSERT INTO supplier_payment (id, tenant_id, receipt_id, supplier_id, amount_cents, method, reference, cash_movement_id, paid_by, authorized_by, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(uuidV7(), TENANT, uuidV7(), uuidV7(), 4000, 'cash', null, supplierMovement, owner.id, owner.id, at);
    store
      .prepare('INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, sale_id, method, reference, cash_session_id, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uuidV7(), TENANT, uuidV7(), 'payment', 5000, at, null, 'cash', null, sessionId, owner.id);
    const layawayId = uuidV7();
    const layawayPayment = store.prepare(
      'INSERT INTO layaway_payment (id, tenant_id, layaway_id, kind, method, amount_cents, reference, cash_session_id, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    layawayPayment.run(uuidV7(), TENANT, layawayId, 'payment', 'cash', 7000, null, sessionId, owner.id, at);
    layawayPayment.run(uuidV7(), TENANT, layawayId, 'refund', 'cash', 1000, null, sessionId, owner.id, at);
  });
  const result = cash.close({
    counts: { 50000: 1, 20000: 1, 10000: 1, 2000: 1, 1000: 1, 200: 2 },
    cardCountedCents: 11_600,
    transferCountedCents: 11_600,
    reason: 'Faltó cambio',
  });
  if (result.status !== 'closed') {
    throw new Error(`expected the cut to close, got ${result.status}`);
  }
  return { sessionId, cutId: result.cut.id };
}

function read(cutId: string): CutReport {
  const report = reader.read(cutId);
  if (report === null) {
    throw new Error('expected a report');
  }
  return report;
}

describe('CutReportReader', () => {
  it('splits the cash of the drawer by where it came from, and it adds up to what the cut expected', () => {
    const { cutId } = busyDay();
    const { cash: flow, expected, counted } = read(cutId);

    expect(flow).toEqual({
      openingFloatCents: 50_000,
      salesCents: 23_200 + 10_440 + 11_600 + 5800 + 11_600,
      accountPaymentsCents: 5000,
      layawayPaymentsCents: 7000,
      entries: { count: 1, amountCents: 10_000 },
      withdrawals: { count: 1, amountCents: 20_000 },
      supplierPayments: { count: 1, amountCents: 4000 },
      expenses: { count: 1, amountCents: 3000 },
      saleRefundsCents: 23_200,
      layawayRefundsCents: 1000,
    });
    const added =
      flow.openingFloatCents +
      flow.salesCents +
      flow.accountPaymentsCents +
      flow.layawayPaymentsCents +
      flow.entries.amountCents -
      flow.withdrawals.amountCents -
      flow.supplierPayments.amountCents -
      flow.expenses.amountCents -
      flow.saleRefundsCents -
      flow.layawayRefundsCents;
    expect(added).toBe(expected.cashCents);
    expect(expected.cashCents).toBe(83_440);
    expect(counted.cashCents).toBe(83_400);
  });

  it('keeps the bills and coins that were counted', () => {
    const { cutId } = busyDay();
    expect(read(cutId).denominations).toEqual([
      { valueCents: 50_000, count: 1, amountCents: 50_000 },
      { valueCents: 20_000, count: 1, amountCents: 20_000 },
      { valueCents: 10_000, count: 1, amountCents: 10_000 },
      { valueCents: 2000, count: 1, amountCents: 2000 },
      { valueCents: 1000, count: 1, amountCents: 1000 },
      { valueCents: 200, count: 2, amountCents: 400 },
    ]);
  });

  it('counts the sales like «Resumen»: completed only, returns apart, the cancelled ones left out (ADR 0100)', () => {
    const { cutId } = busyDay();
    const { sales, credit, layaways } = read(cutId);
    const result = dashboard.summary({ period: 'day', date: localDayOf(Date.now()), topMetric: 'amount', topLimit: 10 }, owner);
    if (result.status !== 'ok') {
      throw new Error('expected the summary');
    }
    const f11 = result.summary.totals;

    // Eight charged sales in the session, one given back whole: it counts neither as a sale nor as a return (E1-68).
    expect(sales.salesCount).toBe(7);
    expect(sales.salesCount).toBe(f11.salesCount);
    expect(sales.grossCents).toBe(f11.totalCents);
    expect(sales.grossSubtotalCents).toBe(f11.subtotalCents);
    expect(sales.grossTaxCents).toBe(f11.taxCents);
    expect(sales.returns).toEqual({ count: 1, amountCents: 11_600 });
    expect(sales.netCents).toBe(f11.netCents);
    expect(sales.netSubtotalCents).toBe(f11.netSubtotalCents);
    expect(sales.netSubtotalCents + sales.netTaxCents).toBe(sales.netCents);
    expect(sales.byMethod).toEqual({ cashCents: 51_040, cardCents: 11_600, transferCents: 11_600, creditCents: 11_600, layawayCents: 0 });
    expect(sales.firstFolio).toBe('T1-000001');
    expect(sales.lastFolio).toBe('T1-000008');
    expect(sales.largestSaleCents).toBe(23_200);
    expect(sales.averageTicketCents).toBe(f11.averageTicketCents);
    expect(sales.piecesMilli).toBe(6000);
    expect(credit).toEqual({ soldCents: 11_600, collectedCents: 5000 });
    expect(layaways).toEqual({ paidCents: 7000, refundedCents: 1000 });
  });

  it('lists the cancellations, the dropped sales, the price changes and «Varios»', () => {
    const { cutId } = busyDay();
    expect(read(cutId).exceptions).toEqual({
      unpaidCancelled: { count: 1, amountCents: 11_600 },
      cancelledSales: { count: 1, amountCents: 11_600 },
      droppedSales: { count: 1, amountCents: 5000 },
      priceOverrides: { count: 1, amountCents: 1160 },
      miscLines: { count: 1, amountCents: 11_600 },
    });
  });

  it('works out cost and profit with the costs of «Resumen», and names the products without a cost', () => {
    const { cutId } = busyDay();
    const { profit, topProducts } = read(cutId);
    const result = dashboard.summary({ period: 'day', date: localDayOf(Date.now()), topMetric: 'amount', topLimit: 10 }, owner);
    if (result.status !== 'ok') {
      throw new Error('expected the summary');
    }

    // Six hammers sold and kept, one returned: five at $60.00; the cancelled sale counts on neither side.
    expect(profit.costOfGoodsCents).toBe(30_000);
    expect(profit.costOfGoodsCents).toBe(result.summary.totals.costOfGoodsCents);
    expect(profit.grossProfitCents).toBe(result.summary.totals.grossProfitCents);
    expect(profit.marginBp).toBe(result.summary.totals.marginBp);
    expect(profit.productsWithoutCost).toBe(1);
    expect(topProducts[0]).toMatchObject({ name: 'Martillo', unit: 'piece', quantityMilli: 6000 });
    expect(topProducts.length).toBeLessThanOrEqual(5);
  });

  it('reads the header of the cut: who opened and closed, the day and the folio', () => {
    const { cutId, sessionId } = busyDay();
    const report = read(cutId);
    expect(report).toMatchObject({
      folio: 'C-000001',
      registerCode: 'T1',
      sessionId,
      openedBy: 'Mauricio',
      cutBy: 'Mauricio',
      businessDay: localDayOf(Date.now()),
      isSupplementary: false,
      reason: 'Faltó cambio',
      amends: null,
    });
  });

  it('marks a supplementary cut and adds up the day with the cut it amends', () => {
    const { cutId: firstCutId } = busyDay();
    const day = localDayOf(Date.now());
    const supplementaryId = cashStore.open(owner.id, 0, undefined, day, firstCutId);
    fixture.sale({ at: nowIso(), sessionId: supplementaryId, businessDay: day, lines: [{ productId: hammer, milli: 1000 }], pay: ['cash'] });
    const session = cashStore.findOpen(day)!;
    const expected = expectedCut(cashStore.totals(session));
    const counted = { cashCents: 11_600, cardCents: 0, transferCents: 0 };
    const { id } = cashStore.close(supplementaryId, { cutBy: owner.id, expected, counted, denominations: { 10000: 1, 1000: 1, 500: 1, 100: 1 }, reason: null }, day);

    const report = read(id);
    const original = read(firstCutId);
    expect(report.isSupplementary).toBe(true);
    expect(report.folio).toBe('C-000002');
    expect(report.sales.salesCount).toBe(1);
    expect(report.amends).toEqual({
      cutAt: original.cutAt,
      cutBy: 'Mauricio',
      combinedExpected: {
        cashCents: original.expected.cashCents + 11_600,
        cardCents: original.expected.cardCents,
        transferCents: original.expected.transferCents,
      },
      combinedCounted: {
        cashCents: original.counted.cashCents + 11_600,
        cardCents: original.counted.cardCents,
        transferCents: original.counted.transferCents,
      },
    });
    expect(reader.list().map((cut) => [cut.folio, cut.isSupplementary])).toEqual([
      ['C-000002', true],
      ['C-000001', false],
    ]);
  });

  it('answers null for a cut that does not exist', () => {
    expect(reader.read(uuidV7())).toBeNull();
  });
});

describe('cut report helpers', () => {
  it('reads the denominations of a cut, and nothing from a column it cannot read', () => {
    expect(denominationLines('{"50000":2,"50":3,"777":1,"100":0}')).toEqual([
      { valueCents: 50_000, count: 2, amountCents: 100_000 },
      { valueCents: 50, count: 3, amountCents: 150 },
    ]);
    expect(denominationLines('not json')).toEqual([]);
    expect(denominationLines('null')).toEqual([]);
  });

  it('reads a price change from its line in the audit log', () => {
    expect(parsePriceOverride('Taquete (de 1/4) (p-1): catalog 50000, charged 40000 ten-thousandths, for this sale only')).toEqual({
      productId: 'p-1',
      catalogPriceE4: 50_000,
      salePriceE4: 40_000,
    });
    expect(parsePriceOverride('something else')).toBeNull();
  });

  it('writes the folio of a cut with six digits', () => {
    expect(formatCutFolio(42)).toBe('C-000042');
  });
});
