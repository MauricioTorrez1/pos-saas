import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { ClubSettings } from '../../shared/club';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { CashSessionStore } from '../cash/cash-session-store';
import { PendingSales } from '../checkout/pending-sales';
import { SalePayments } from '../checkout/sale-payments';
import { AccountBook } from '../customers/account-book';
import { CustomerBook } from '../customers/customer-book';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { ReturnService } from '../returns/return-service';
import { ReturnStore } from '../returns/return-store';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { parsePullResponse } from '../sync/pull-protocol';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { ClubBook } from './club-book';

const TENANT = 'tenant-a';
const HAMMER = uuidV7();
const NAIL = uuidV7();
/** $116.00 with VAT; it costs $50.00 before VAT, so it earns. */
const HAMMER_PRICE_E4 = 1_160_000;
/** $11.60 with VAT; it costs $9.90 before VAT, a margin of 1 %, so it earns nothing. */
const NAIL_PRICE_E4 = 116_000;
/** 1 point per $10 paid, worth $1 each. */
const SETTINGS: ClubSettings = { pointsEnabled: true, centsPerPoint: 1_000, pointValueCents: 100, expiryMonths: 0, marginFloorBp: 500 };

let directory: string;
let store: LocalStore;
let auth: AuthService;
let customers: CustomerBook;
let accounts: AccountBook;
let sales: SaleStore;
let club: ClubBook;
let pending: PendingSales;
let returns: ReturnService;
let owner: UserSummary;
let cashier: UserSummary;
let sessionId: string | null;
let clock: Date;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'club-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  customers = new CustomerBook(store, TENANT, auth, new AuditLog(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  auth.logout();
  auth.login(cashier.id, '5555');
  clock = new Date();
  sales = new SaleStore(store, TENANT);
  sessionId = new CashSessionStore(store, TENANT).open(cashier.id, 50_000);
  const gate = new OwnerGate(auth, new AuditLog(store, TENANT));
  club = new ClubBook(store, TENANT, { audit: new AuditLog(store, TENANT), gate, now: () => clock });
  sales.onCompleted((saleId, payments, completedAt) => club.onSaleCompleted(saleId, payments, completedAt));
  const returnStore = new ReturnStore(store, TENANT);
  returnStore.onRegistered((returnId, saleId, occurredAt) => club.onReturnRegistered(returnId, saleId, occurredAt));
  returns = new ReturnService(returnStore, auth, { openSessionId: () => sessionId });
  accounts = new AccountBook(store, TENANT, {
    audit: new AuditLog(store, TENANT),
    gate,
    openSessionId: () => sessionId,
    coreConfigured: false,
    onPayment: (customerId, paymentId, amountCents, occurredAt) => club.onAccountPayment(customerId, paymentId, amountCents, occurredAt),
  });
  pending = new PendingSales(new ProductCatalog(store, TENANT), sales, () => ({ cashierId: cashier.id, cashSessionId: sessionId! }), null, null, club);
  const insert = store.prepare(
    "INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, unit_cost_e6) VALUES (?, ?, ?, 'piece', ?, 'rate', 1600, ?)",
  );
  insert.run(HAMMER, TENANT, 'Martillo', HAMMER_PRICE_E4, 50_000_000);
  insert.run(NAIL, TENANT, 'Clavo', NAIL_PRICE_E4, 9_900_000);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Turns the points on and enrolls a customer with a list that takes 10 % off. */
function maestro(settings: ClubSettings = SETTINGS): string {
  auth.logout();
  auth.login(owner.id, '4321');
  expect(club.saveSettings({ settings }, owner).status).toBe('saved');
  const list = club.savePriceList({ name: 'Maestros', discountBp: 1_000, isActive: true, specialPrices: [] }, owner);
  if (list.status !== 'saved') throw new Error(list.status);
  const saved = customers.save({ name: 'Maestro Ramírez', phone: '5512345678', email: null, fiscal: null, notes: null, isActive: true, privacyAccepted: true });
  if (saved.status !== 'saved') throw new Error(saved.status);
  const member = club.saveMember({ customerId: saved.customer.id, trade: 'Plomero', priceListId: list.value.id, isActive: true }, owner);
  expect(member.status).toBe('saved');
  auth.logout();
  auth.login(cashier.id, '5555');
  return saved.customer.id;
}

/** Saves a pending sale as the sale screen does, and fails when the register prices it otherwise. */
function sale(customerId: string | null, productId: string, pieces: number, expectedTotalCents: number): string {
  const result = pending.save({
    idempotencyKey: uuidV7(),
    lines: [{ productId, quantityMilli: pieces * 1_000 }],
    expectedTotalCents,
    ...(customerId === null ? {} : { customerId }),
  });
  if (result.status !== 'saved') throw new Error(JSON.stringify(result));
  return result.sale.id;
}

function payments(): SalePayments {
  return new SalePayments(
    sales,
    { checkout: () => Promise.reject(new Error('The tests complete sales with confirm')) },
    { printer: { print: () => Promise.resolve() } as never, businessName: () => 'Tlapalería' },
    { customerOf: (saleId) => sales.customerOf(saleId), check: (check) => accounts.checkCredit(check, auth.currentUser()!) },
    club,
  );
}

function kinds(customerId: string): [string, number][] {
  return club
    .summary(customerId)
    .entries.map(({ kind, points }): [string, number] => [kind, points])
    .reverse();
}

function pushErrors(): unknown[] {
  const operations = new SyncOutbox(store, TENANT).pending(200).map(({ attempts: _attempts, ...operation }) => operation);
  return contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations });
}

describe('price lists', () => {
  it('sells to a member at his list price and to anybody else at the public one', () => {
    const customerId = maestro();

    // $116.00 less 10 % is $104.40.
    expect(() => sale(customerId, HAMMER, 1, 10_440)).not.toThrow();
    expect(() => sale(null, HAMMER, 1, 11_600)).not.toThrow();
    expect(club.pricesFor(customerId, [HAMMER, NAIL])).toEqual({ priceListName: 'Maestros', prices: { [HAMMER]: 1_044_000, [NAIL]: 114_900 } });
  });

  it('lets only the owner enroll a member, and a cashier with his PIN', () => {
    const customerId = maestro();

    expect(club.saveMember({ customerId, trade: null, priceListId: null, isActive: true }, cashier).status).toBe('authorization_required');
    expect(club.saveMember({ customerId, trade: null, priceListId: null, isActive: true, ownerPin: '4321' }, cashier).status).toBe('saved');
    expect(club.pricesFor(customerId, [HAMMER])).toBeNull();
  });
});

describe('earning points', () => {
  it('earns on a paid sale, prints it on the ticket and queues the movement for the core', () => {
    const customerId = maestro();
    const saleId = sale(customerId, HAMMER, 1, 10_440);

    expect(payments().confirm({ saleId, cashReceivedCents: 10_440, transfers: [] }).status).toBe('completed');

    expect(kinds(customerId)).toEqual([['earn', 10]]);
    expect(club.ticketInfo(saleId)).toEqual({ priceListName: 'Maestros', savedCents: 1_160, pointsEarned: 10, pointsRedeemed: 0, balancePoints: 10 });
    expect(pushErrors()).toEqual([]);
  });

  it('earns nothing on what sells below the margin floor', () => {
    const customerId = maestro();
    const saleId = sale(customerId, NAIL, 20, 22_980);

    expect(payments().confirm({ saleId, cashReceivedCents: 22_980, transfers: [] }).status).toBe('completed');

    expect(kinds(customerId)).toEqual([]);
  });

  it('earns what went on credit only once it is paid', () => {
    const customerId = maestro();
    store.prepare('UPDATE customer SET credit_limit_cents = 50000 WHERE id = ?').run(customerId);
    const saleId = sale(customerId, HAMMER, 1, 10_440);

    expect(payments().confirm({ saleId, cashReceivedCents: 0, transfers: [], accountCents: 10_440 }).status).toBe('completed');
    expect(kinds(customerId)).toEqual([]);

    expect(accounts.recordPayment({ customerId, amountCents: 5_500, method: 'cash', reference: null }, owner).status).toBe('recorded');
    expect(kinds(customerId)).toEqual([['earn', 5]]);
    expect(pushErrors()).toEqual([]);
  });
});

describe('redeeming points', () => {
  function withTenPoints(): string {
    const customerId = maestro();
    const first = sale(customerId, HAMMER, 1, 10_440);
    expect(payments().confirm({ saleId: first, cashReceivedCents: 10_440, transfers: [] }).status).toBe('completed');
    return customerId;
  }

  it('refuses what is not whole points, what passes the balance and what takes the sale below its cost', () => {
    const customerId = withTenPoints();
    const hammer = sale(customerId, HAMMER, 1, 10_440);
    const nail = sale(customerId, NAIL, 1, 1_149);

    expect(payments().confirm({ saleId: hammer, cashReceivedCents: 10_000, transfers: [], pointsCents: 440 })).toMatchObject({ reason: 'not_whole_points' });
    expect(payments().confirm({ saleId: hammer, cashReceivedCents: 8_440, transfers: [], pointsCents: 2_000 })).toMatchObject({ reason: 'over_balance', balancePoints: 10 });
    expect(payments().confirm({ saleId: nail, cashReceivedCents: 1_049, transfers: [], pointsCents: 100 })).toMatchObject({ reason: 'below_cost', maxCents: 0 });
    expect(payments().confirm({ saleId: nail, cashReceivedCents: 1_049, transfers: [], pointsCents: 100 }).status).toBe('points_refused');
    expect(kinds(customerId)).toEqual([['earn', 10]]);
  });

  it('pays part of a sale with points, which earns only on the rest, and gives them back on a return', () => {
    const customerId = withTenPoints();
    const saleId = sale(customerId, HAMMER, 1, 10_440);
    expect(club.redeemOptions(saleId)).toEqual({ balancePoints: 10, pointValueCents: 100, maxCents: 1_000 });

    expect(payments().confirm({ saleId, cashReceivedCents: 9_440, transfers: [], pointsCents: 1_000 }).status).toBe('completed');
    expect(kinds(customerId)).toEqual([['earn', 10], ['redeem', -10], ['earn', 9]]);
    expect(club.ticketInfo(saleId)).toMatchObject({ pointsEarned: 9, pointsRedeemed: 10, balancePoints: 9 });

    const [line] = store.prepare('SELECT id FROM sale_line WHERE sale_id = ?').all(saleId) as { id: string }[];
    const back = returns.create({ saleId, lines: [{ saleLineId: line!.id, quantityMilli: 1_000 }], reason: 'Salió defectuoso', ownerPin: '4321' });

    expect(back.status).toBe('returned');
    expect(kinds(customerId)).toEqual([['earn', 10], ['redeem', -10], ['earn', 9], ['reverse', -9], ['restore', 10]]);
    expect(club.summary(customerId).balancePoints).toBe(10);
    expect(pushErrors()).toEqual([]);
  });
});

describe('the ledger', () => {
  it('expires what is left once the months pass, and only once', () => {
    const customerId = maestro({ ...SETTINGS, expiryMonths: 1 });
    const saleId = sale(customerId, HAMMER, 1, 10_440);
    expect(payments().confirm({ saleId, cashReceivedCents: 10_440, transfers: [] }).status).toBe('completed');

    clock = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);

    expect(club.sweepExpired(customerId)).toBe(10);
    expect(club.sweepExpired(customerId)).toBe(0);
    expect(kinds(customerId)).toEqual([['earn', 10], ['expire', -10]]);
    expect(club.report()).toMatchObject({ outstandingPoints: 0 });
  });

  it('keeps the movements of other registers once, and never changes nor deletes one', () => {
    const customerId = maestro();
    const entryId = uuidV7();
    const page = parsePullResponse({
      changes: [
        {
          seq: 1,
          entityType: 'loyalty_entry',
          entityId: entryId,
          deleted: false,
          schemaVersion: 1,
          changedAt: '2026-12-10T10:00:00.000Z',
          payload: { customerId, kind: 'earn', points: 7, occurredAt: '2026-12-10T10:00:00.000Z', expiresAt: null, lotId: null, saleId: uuidV7(), returnId: null, accountPaymentId: null, valueCents: null },
        },
      ],
      nextCursor: '1',
      hasMore: false,
    });
    const applier = new ChangeApplier(store, TENANT, customers);
    applier.apply(page);
    applier.apply(page);

    expect(club.summary(customerId)).toMatchObject({ balancePoints: 7, balanceValueCents: 700 });
    expect(() => store.prepare('UPDATE loyalty_entry SET points = 1 WHERE id = ?').run(entryId)).toThrow();
    expect(() => store.prepare('DELETE FROM loyalty_entry WHERE id = ?').run(entryId)).toThrow();
  });

  it('fails a page with a movement that breaks a rule of the ledger instead of dropping it', () => {
    const customerId = maestro();
    const page = parsePullResponse({
      changes: [
        {
          seq: 1,
          entityType: 'loyalty_entry',
          entityId: uuidV7(),
          deleted: false,
          schemaVersion: 1,
          changedAt: '2026-12-10T10:00:00.000Z',
          payload: { customerId, kind: 'earn', points: 7, occurredAt: '2026-12-10T10:00:00.000Z', expiresAt: null, lotId: null, saleId: null, returnId: null, accountPaymentId: null, valueCents: null },
        },
      ],
      nextCursor: '1',
      hasMore: false,
    });

    expect(() => new ChangeApplier(store, TENANT, customers).apply(page)).toThrow();
    expect(club.summary(customerId).balancePoints).toBe(0);
  });

  it('reports the members, what they bought and what the business owes in points', () => {
    const customerId = maestro();
    const saleId = sale(customerId, HAMMER, 1, 10_440);
    expect(payments().confirm({ saleId, cashReceivedCents: 10_440, transfers: [] }).status).toBe('completed');

    expect(club.report()).toMatchObject({
      outstandingPoints: 10,
      members: [{ customerId, saleCount: 1, salesCents: 10_440, balancePoints: 10 }],
    });
  });
});
