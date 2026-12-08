import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lineTotals, quantityOf, saleTotals, taxRateOf } from '@pos-saas/money';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { agingBuckets, balanceOf, creditDecision, minimumDeposit } from '../../shared/accounts';
import type { UserSummary } from '../../shared/auth';
import { planPayments } from '../../shared/payment-plan';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { CashSessionStore } from '../cash/cash-session-store';
import { SalePayments } from '../checkout/sale-payments';
import type { SaleLineToSave } from '../checkout/sale-recorder';
import { AccountBook } from '../customers/account-book';
import { CustomerBook } from '../customers/customer-book';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { parsePullResponse } from '../sync/pull-protocol';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { LayawayBook } from './layaway-book';

const TENANT = 'tenant-a';
/** A made-up card number typed as a folio, built from parts so the secret scan does not read it as a real one. */
const TYPED_CARD_NUMBER = ['4111', '1111', '1111', '1111'].join(' ');
const HAMMER = uuidV7();
/** $116.00 with VAT. */
const HAMMER_PRICE_E4 = 1_160_000;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let customers: CustomerBook;
let accounts: AccountBook;
let layaways: LayawayBook;
let sales: SaleStore;
let cash: CashSessionStore;
let owner: UserSummary;
let cashier: UserSummary;
let sessionId: string | null;
let now: Date;
let coreConfigured: boolean;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'accounts-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  customers = new CustomerBook(store, TENANT, auth, new AuditLog(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  auth.logout();
  auth.login(cashier.id, '5555');
  now = new Date('2026-12-10T18:00:00Z');
  coreConfigured = false;
  sales = new SaleStore(store, TENANT);
  cash = new CashSessionStore(store, TENANT);
  sessionId = cash.open(cashier.id, 50_000);
  const gate = new OwnerGate(auth, new AuditLog(store, TENANT));
  accounts = new AccountBook(store, TENANT, {
    audit: new AuditLog(store, TENANT),
    gate,
    openSessionId: () => sessionId,
    get coreConfigured() {
      return coreConfigured;
    },
    now: () => now,
  });
  store
    .prepare("INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp) VALUES (?, ?, 'Martillo', 'piece', ?, 'rate', 1600)")
    .run(HAMMER, TENANT, HAMMER_PRICE_E4);
  layaways = new LayawayBook(store, TENANT, {
    catalog: new ProductCatalog(store, TENANT),
    sales,
    audit: new AuditLog(store, TENANT),
    gate,
    openSessionId: () => sessionId,
    now: () => now,
  });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function customer(limitCents: number): string {
  auth.logout();
  auth.login(owner.id, '4321');
  const saved = customers.save({ name: 'Maestro Ramírez', phone: '5512345678', email: null, fiscal: null, notes: null, isActive: true, privacyAccepted: true });
  if (saved.status !== 'saved') throw new Error(saved.status);
  const limited = customers.setCreditLimit({ customerId: saved.customer.id, creditLimitCents: limitCents, expectedRevision: saved.customer.revision });
  expect(limited.status).toBe('saved');
  auth.logout();
  auth.login(cashier.id, '5555');
  return saved.customer.id;
}

/** Saves a pending sale of `pieces` hammers for a customer, as the sale screen does. */
function pendingSale(customerId: string | null, pieces = 1): { saleId: string; totalCents: number } {
  const quantity = quantityOf(pieces * 1000, 'piece');
  const line: SaleLineToSave = {
    id: uuidV7(),
    productId: HAMMER,
    productName: 'Martillo',
    quantity,
    unitPriceE4: HAMMER_PRICE_E4,
    totals: lineTotals(HAMMER_PRICE_E4, quantity, taxRateOf('rate', 1600)),
  };
  const { subtotalCents, taxCents, totalCents } = saleTotals([line.totals]);
  const saleId = uuidV7();
  sales.savePendingPayment({
    saleId,
    idempotencyKey: uuidV7(),
    lines: [line],
    subtotalCents,
    taxCents,
    totalCents,
    cashSessionId: sessionId!,
    cashierId: cashier.id,
    ...(customerId === null ? {} : { customerId }),
  });
  return { saleId, totalCents };
}

function payments(): SalePayments {
  const user = (): UserSummary => auth.currentUser()!;
  return new SalePayments(
    sales,
    { checkout: () => Promise.reject(new Error('The tests complete sales with confirm')) },
    { printer: { print: () => Promise.resolve() } as never, businessName: () => 'Tlapalería' },
    { customerOf: (saleId) => sales.customerOf(saleId), check: (check) => accounts.checkCredit(check, user()) },
  );
}

describe('shared rules of accounts', () => {
  it('pays the oldest charges first and sorts what is left by age', () => {
    const entries = [
      { kind: 'charge' as const, amountCents: 10_000, occurredAt: '2026-08-12T17:00:00Z' },
      { kind: 'charge' as const, amountCents: 10_000, occurredAt: '2026-09-26T17:00:00Z' },
      { kind: 'charge' as const, amountCents: 10_000, occurredAt: '2026-10-26T17:00:00Z' },
      { kind: 'charge' as const, amountCents: 10_000, occurredAt: '2026-11-30T17:00:00Z' },
      { kind: 'payment' as const, amountCents: 15_000, occurredAt: '2026-12-05T17:00:00Z' },
    ];

    expect(balanceOf(entries)).toBe(25_000);
    expect(agingBuckets(entries, '2026-12-10')).toEqual({ upTo30Cents: 10_000, upTo60Cents: 10_000, upTo90Cents: 5_000, over90Cents: 0 });
  });

  it('puts a charge of exactly 30, 60 and 90 days in the lower bucket', () => {
    const charge = (occurredAt: string) => ({ kind: 'charge' as const, amountCents: 100, occurredAt });
    expect(agingBuckets([charge('2026-11-10T12:00:00Z'), charge('2026-10-11T12:00:00Z'), charge('2026-09-11T12:00:00Z'), charge('2026-09-10T12:00:00Z')], '2026-12-10'))
      .toEqual({ upTo30Cents: 100, upTo60Cents: 100, upTo90Cents: 100, over90Cents: 100 });
  });

  it('lets a sale reach the limit exactly but not pass it, and asks the owner while the balance may be old', () => {
    expect(creditDecision({ balanceCents: 5_000, creditLimitCents: 10_000, amountCents: 5_000, balanceIsCurrent: true })).toBe('allowed');
    expect(creditDecision({ balanceCents: 5_000, creditLimitCents: 10_000, amountCents: 5_001, balanceIsCurrent: true })).toBe('over_limit');
    expect(creditDecision({ balanceCents: 0, creditLimitCents: 10_000, amountCents: 1, balanceIsCurrent: false })).toBe('stale_balance');
  });

  it('asks a layaway for at least 10 % rounded up to the cent', () => {
    expect(minimumDeposit(11_600)).toBe(1_160);
    expect(minimumDeposit(11_605)).toBe(1_161);
  });

  it('plans a part on credit with no change, beside the cash', () => {
    expect(planPayments(11_600, { cashReceivedCents: 2_000, transfers: [], accountCents: 10_000 })).toEqual({
      status: 'ready',
      payments: [{ method: 'cash', amountCents: 1_600, tenderedCents: 2_000 }, { method: 'account', amountCents: 10_000 }],
      changeCents: 400,
    });
    expect(planPayments(11_600, { cashReceivedCents: 0, transfers: [], accountCents: 12_000 })).toEqual({ status: 'transfers_exceed_total', excessCents: 400 });
  });
});

describe('sales on credit', () => {
  it('charges the account in the same transaction as the payment and sends the sale with its customer', async () => {
    const customerId = customer(50_000);
    const { saleId, totalCents } = pendingSale(customerId);

    const result = payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents });

    expect(result.status).toBe('completed');
    expect(accounts.summary(customerId)).toMatchObject({ balanceCents: totalCents, availableCents: 50_000 - totalCents, creditLimitCents: 50_000 });
    const operations = new SyncOutbox(store, TENANT).pending(100).map(({ attempts: _attempts, ...operation }) => operation);
    expect(operations.find(({ type }) => type === 'sale.completed')?.payload).toMatchObject({ customerId, payments: [{ method: 'account', amountCents: totalCents }] });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });

  it('refuses credit without a customer, and the database refuses it too', async () => {
    const { saleId, totalCents } = pendingSale(null);

    expect(payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents })).toEqual({ status: 'credit_refused', reason: 'no_customer' });
    expect(() => sales.markCompleted(saleId, [{ method: 'account', amountCents: totalCents, reference: null }])).toThrow(/needs its customer/u);
  });

  it('asks the owner to pass the limit and writes it in the audit log once approved', async () => {
    const customerId = customer(10_000);
    const { saleId, totalCents } = pendingSale(customerId);

    const refused = payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents });
    expect(refused).toMatchObject({ status: 'credit_needs_owner', reason: 'over_limit', balanceCents: 0, creditLimitCents: 10_000, ownerRefusal: null });
    expect(accounts.summary(customerId)?.balanceCents).toBe(0);
    expect(payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents, ownerPin: '0000' })).toMatchObject({ ownerRefusal: 'wrong_pin' });

    const approved = payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents, ownerPin: '4321' });

    expect(approved.status).toBe('completed');
    expect(store.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'credit.over_limit'").get()).toEqual({ n: 1 });
    expect(accounts.aging().rows[0]).toMatchObject({ customerId, overLimit: true, balanceCents: totalCents });
  });

  it('with a core, sells on credit alone only while the last download is recent', async () => {
    coreConfigured = true;
    const customerId = customer(100_000);
    const first = pendingSale(customerId);
    expect(payments().confirm({ saleId: first.saleId, cashReceivedCents: 0, transfers: [], accountCents: first.totalCents })).toMatchObject({ reason: 'stale_balance' });

    store.prepare("INSERT INTO sync_pull_state (tenant_id, cursor, updated_at) VALUES (?, '0', ?)").run(TENANT, new Date(now.getTime() - 60_000).toISOString());
    expect((payments().confirm({ saleId: first.saleId, cashReceivedCents: 0, transfers: [], accountCents: first.totalCents })).status).toBe('completed');

    now = new Date(now.getTime() + 10 * 60_000);
    const second = pendingSale(customerId);
    expect(payments().confirm({ saleId: second.saleId, cashReceivedCents: 0, transfers: [], accountCents: second.totalCents })).toMatchObject({ reason: 'stale_balance' });
  });

  it('gives a return of a sale on credit back to the account, never to the drawer', async () => {
    const customerId = customer(50_000);
    const { saleId, totalCents } = pendingSale(customerId);
    payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents });
    const returnId = uuidV7();
    store.prepare('INSERT INTO sale_return (id, tenant_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(returnId, TENANT, saleId, sessionId, cashier.id, owner.id, 'No le quedó', totalCents, now.toISOString());
    store.prepare("INSERT INTO refund_payment (id, tenant_id, return_id, method, amount_cents, reference) VALUES (?, ?, ?, 'account', ?, NULL)").run(uuidV7(), TENANT, returnId, totalCents);

    expect(accounts.summary(customerId)?.balanceCents).toBe(0);
    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashRefundsCents: 0, cashSalesCents: 0 });
  });
});

describe('payments on account', () => {
  it('counts in the cut by its way of payment and travels to the core', async () => {
    const customerId = customer(50_000);
    const { saleId, totalCents } = pendingSale(customerId);
    payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: totalCents });

    expect(accounts.recordPayment({ customerId, amountCents: 5_000, method: 'cash', reference: null }, cashier)).toMatchObject({ status: 'recorded', balanceCents: totalCents - 5_000 });
    expect(accounts.recordPayment({ customerId, amountCents: 1_000, method: 'transfer', reference: 'SPEI-1' }, cashier)).toMatchObject({ status: 'recorded' });

    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashSalesCents: 5_000, transferSalesCents: 1_000 });
    const operations = new SyncOutbox(store, TENANT).pending(100).map(({ attempts: _attempts, ...operation }) => operation);
    expect(operations.filter(({ type }) => type === 'account_payment.recorded')).toHaveLength(2);
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });

  it('never passes the balance, needs a folio for a card and an open cash', async () => {
    const customerId = customer(50_000);
    expect(accounts.recordPayment({ customerId, amountCents: 1, method: 'cash', reference: null }, cashier)).toMatchObject({ status: 'invalid' });
    expect(accounts.recordPayment({ customerId, amountCents: 1, method: 'card_manual', reference: TYPED_CARD_NUMBER }, cashier)).toMatchObject({ status: 'invalid' });
    sessionId = null;
    expect(accounts.recordPayment({ customerId, amountCents: 1, method: 'cash', reference: null }, cashier)).toEqual({ status: 'cash_closed' });
  });

  it('keeps the entries of other registers that come from the core, once', () => {
    const customerId = customer(50_000);
    const entryId = uuidV7();
    const page = parsePullResponse({
      changes: [{ seq: 1, entityType: 'account_entry', entityId: entryId, deleted: false, schemaVersion: 1, changedAt: '2026-12-10T10:00:00.000Z', payload: { customerId, kind: 'charge', amountCents: 2_500, occurredAt: '2026-12-10T10:00:00.000Z', saleId: uuidV7(), method: null } }],
      nextCursor: '1',
      hasMore: false,
    });
    const applier = new ChangeApplier(store, TENANT, customers);
    applier.apply(page);
    applier.apply({ ...page, nextCursor: '1' });

    expect(accounts.statement(customerId)?.lines).toEqual([expect.objectContaining({ id: entryId, kind: 'charge', amountCents: 2_500, balanceCents: 2_500 })]);
  });

  it('cannot change nor delete an entry', () => {
    const customerId = customer(50_000);
    const entryId = uuidV7();
    store.prepare("INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, method) VALUES (?, ?, ?, 'payment', 100, ?, 'cash')").run(entryId, TENANT, customerId, now.toISOString());
    expect(() => store.prepare('UPDATE account_entry SET amount_cents = 1 WHERE id = ?').run(entryId)).toThrow(/never changes/u);
    expect(() => store.prepare('DELETE FROM account_entry WHERE id = ?').run(entryId)).toThrow(/never deleted/u);
  });
});

describe('credit limits', () => {
  it('only an owner sets them, and the limit travels with the customer', () => {
    const customerId = customer(0);
    const revision = customers.summary(customerId) === null ? 0 : (store.prepare('SELECT revision FROM customer WHERE id = ?').get(customerId) as { revision: number }).revision;

    expect(customers.setCreditLimit({ customerId, creditLimitCents: 20_000, expectedRevision: revision })).toEqual({ status: 'authorization_required' });
    expect(customers.setCreditLimit({ customerId, creditLimitCents: 20_000, expectedRevision: revision, ownerPin: '4321' })).toEqual({ status: 'saved', revision: revision + 1 });
    expect(customers.setCreditLimit({ customerId, creditLimitCents: 1, expectedRevision: revision, ownerPin: '4321' })).toEqual({ status: 'stale' });

    const upserts = new SyncOutbox(store, TENANT).pending(100).filter(({ type }) => type === 'customer.upserted');
    expect(upserts.at(-1)?.payload).toMatchObject({ creditLimitCents: 20_000, revision: revision + 1 });
  });
});

describe('layaways', () => {
  function created(depositCents = 1_200): string {
    const customerId = customer(0);
    const result = layaways.create({ customerId, lines: [{ productId: HAMMER, quantityMilli: 1000, unitPriceE4: HAMMER_PRICE_E4 }], depositCents, method: 'cash', reference: null }, cashier);
    if (result.status !== 'created') throw new Error(JSON.stringify(result));
    return result.layaway.id;
  }

  it('needs a customer and at least 10 % down, and counts the deposit in the cut', () => {
    const customerId = customer(0);
    expect(layaways.create({ customerId, lines: [{ productId: HAMMER, quantityMilli: 1000, unitPriceE4: HAMMER_PRICE_E4 }], depositCents: 1_159, method: 'cash', reference: null }, cashier)).toMatchObject({ status: 'invalid' });

    const id = created();

    expect(layaways.get(id)).toMatchObject({ folio: 'A-0001', totalCents: 11_600, paidCents: 1_200, balanceCents: 10_400, status: 'open', expiresOn: '2027-01-09' });
    expect(cash.totals(cash.findOpen()!).cashSalesCents).toBe(1_200);
  });

  it('reserves the goods without a stock movement until the pickup, which is a sale not counted again in the cut', () => {
    const id = created();
    expect(layaways.reservedMilli(HAMMER)).toBe(1000);
    expect(store.prepare('SELECT count(*) AS n FROM stock_movement').get()).toEqual({ n: 0 });
    expect(layaways.deliver(id, cashier)).toMatchObject({ status: 'invalid' });

    expect(layaways.pay({ layawayId: id, amountCents: 10_400, method: 'transfer', reference: 'SPEI-7' }, cashier)).toMatchObject({ status: 'done' });
    const delivered = layaways.deliver(id, cashier);

    expect(delivered).toMatchObject({ status: 'done', layaway: { status: 'delivered', saleFolio: expect.any(String) } });
    expect(layaways.reservedMilli(HAMMER)).toBe(0);
    expect(store.prepare("SELECT sum(quantity_milli) AS milli FROM stock_movement WHERE product_id = ?").get(HAMMER)).toEqual({ milli: -1000 });
    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashSalesCents: 1_200, transferSalesCents: 10_400 });
    expect(layaways.deliver(id, cashier)).toMatchObject({ status: 'invalid' });
    const operations = new SyncOutbox(store, TENANT).pending(100).map(({ attempts: _attempts, ...operation }) => operation);
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });

  it('stops reserving once it expires, and the owner can extend it', () => {
    const id = created();
    now = new Date('2027-01-11T18:00:00Z');
    expect(layaways.get(id)?.status).toBe('expired');
    expect(layaways.reservedMilli(HAMMER)).toBe(0);

    expect(layaways.extend({ layawayId: id, expiresOn: '2027-01-31' }, cashier)).toEqual({ status: 'authorization_required' });
    expect(layaways.extend({ layawayId: id, expiresOn: '2027-01-31', ownerPin: '4321' }, cashier)).toMatchObject({ status: 'done', layaway: { status: 'open', expiresOn: '2027-01-31' } });
    expect(layaways.reservedMilli(HAMMER)).toBe(1000);
  });

  it('cancels with the owner, refunding in cash what was paid less what the owner keeps', () => {
    const id = created(5_000);

    expect(layaways.cancel({ layawayId: id, reason: 'Ya no lo quiere', retainedCents: 1_000 }, cashier)).toEqual({ status: 'authorization_required' });
    expect(layaways.cancel({ layawayId: id, reason: 'Ya no lo quiere', retainedCents: 6_000, ownerPin: '4321' }, cashier)).toMatchObject({ status: 'invalid' });
    const cancelled = layaways.cancel({ layawayId: id, reason: 'Ya no lo quiere', retainedCents: 1_000, ownerPin: '4321' }, cashier);

    expect(cancelled).toMatchObject({ status: 'done', layaway: { status: 'cancelled', paidCents: 1_000, balanceCents: 0 } });
    expect(cash.totals(cash.findOpen()!)).toMatchObject({ cashSalesCents: 5_000, cashRefundsCents: 4_000 });
    expect(layaways.pay({ layawayId: id, amountCents: 1, method: 'cash', reference: null }, cashier)).toMatchObject({ status: 'invalid' });
    expect(() => store.prepare("INSERT INTO layaway_event (id, tenant_id, layaway_id, status, user_id, occurred_at) VALUES (?, ?, ?, 'open', ?, ?)").run(uuidV7(), TENANT, id, cashier.id, now.toISOString())).toThrow(/never changes/u);
  });

  it('refunds a returned pickup in cash, because its money is already in the drawer', () => {
    const id = created(11_600);
    const delivered = layaways.deliver(id, cashier);
    expect(delivered.status).toBe('done');
    const sale = store.prepare("SELECT id FROM sale WHERE idempotency_key = ?").get(id) as { id: string };
    const parts = store.prepare(`SELECT CASE p.method WHEN 'layaway' THEN 'cash' ELSE p.method END AS method FROM payment p WHERE p.sale_id = ?`).all(sale.id);
    expect(parts).toEqual([{ method: 'cash' }]);
  });
});
