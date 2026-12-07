import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lineTotals, quantityOf, saleTotals, taxRateOf } from '@pos-saas/money';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { ERASED_CUSTOMER_NAME, cleanCustomer, type Customer, type SaveCustomerRequest } from '../../shared/customers';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import type { SaleLineToSave } from '../checkout/sale-recorder';
import { LocalStore } from '../local-store/local-store';
import { SaleStore } from '../local-store/sale-store';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { parsePullResponse, type CustomerState } from '../sync/pull-protocol';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import { CustomerBook } from './customer-book';
import { parseSaveCustomerRequest } from './customers-ipc';

const TENANT = 'tenant-a';

let directory: string;
let store: LocalStore;
let auth: AuthService;
let book: CustomerBook;
let owner: UserSummary;
let cashier: UserSummary;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'customers-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  book = new CustomerBook(store, TENANT, auth, new AuditLog(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  asCashier();
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function asCashier(): void {
  auth.logout();
  auth.login(cashier.id, '5555');
}

function asOwner(): void {
  auth.logout();
  auth.login(owner.id, '4321');
}

const JUAN: SaveCustomerRequest = {
  name: '  Juan Pérez ',
  phone: '55 1234-5678',
  email: null,
  fiscal: null,
  notes: null,
  isActive: true,
  privacyAccepted: true,
};

const FISCAL = { rfc: 'pejj800101ab1', legalName: 'JUAN PEREZ JIMENEZ', taxRegime: '612', postalCode: '06600', cfdiUse: 'g03' };

function created(request: SaveCustomerRequest = JUAN): Customer {
  const result = book.save(request);
  if (result.status !== 'saved') {
    throw new Error(`Expected saved, got ${result.status}`);
  }
  return result.customer;
}

function operations(): { opId: string; deviceSeq: number; type: string; schemaVersion: number; occurredAt: string; payload: Readonly<Record<string, unknown>> }[] {
  return new SyncOutbox(store, TENANT)
    .pending(100)
    .filter(({ type }) => type === 'customer.upserted')
    .map(({ attempts: _attempts, ...operation }) => operation);
}

function auditActions(): string[] {
  return (store.prepare("SELECT action || ': ' || detail AS line FROM audit_log WHERE entity = 'customer' ORDER BY rowid").all() as { line: string }[]).map(
    ({ line }) => line,
  );
}

describe('the rules of a customer', () => {
  it('cleans what was typed: trims, keeps the digits of the phone and puts the RFC in upper case', () => {
    const { draft, errors } = cleanCustomer({ ...JUAN, fiscal: FISCAL });

    expect(errors).toEqual([]);
    expect(draft).toMatchObject({ name: 'Juan Pérez', phone: '5512345678', fiscal: { rfc: 'PEJJ800101AB1', cfdiUse: 'G03' } });
  });

  it.each([
    [{ name: ' ' }, 'name', 'required'],
    [{ phone: '55-12' }, 'phone', 'invalid_format'],
    [{ email: 'juan@' }, 'email', 'invalid_format'],
    [{ fiscal: { ...FISCAL, rfc: 'XAXX010101000' } }, 'fiscal.rfc', 'generic_rfc_not_allowed'],
    [{ fiscal: { ...FISCAL, rfc: 'PEJJ801301AB1' } }, 'fiscal.rfc', 'invalid_format'],
    [{ fiscal: { ...FISCAL, taxRegime: '601' } }, 'fiscal.taxRegime', 'regime_does_not_fit_taxpayer_type'],
    [{ fiscal: { ...FISCAL, rfc: 'ABC800101AB1', taxRegime: '601', cfdiUse: 'D01' } }, 'fiscal.cfdiUse', 'use_does_not_fit_taxpayer_type'],
    [{ fiscal: { ...FISCAL, cfdiUse: 'CN01' } }, 'fiscal.cfdiUse', 'use_does_not_fit_regime'],
    [{ fiscal: { ...FISCAL, postalCode: '6600' } }, 'fiscal.postalCode', 'invalid_format'],
  ])('refuses %o with %s %s, the same rule as the core', (change, field, code) => {
    expect(cleanCustomer({ ...JUAN, ...change }).errors).toContainEqual({ field, code });
  });

  it('takes empty fiscal fields as no fiscal data', () => {
    expect(cleanCustomer({ ...JUAN, fiscal: { rfc: ' ', legalName: '', taxRegime: '', postalCode: '', cfdiUse: '' } }).draft.fiscal).toBeNull();
  });
});

describe('a customer at the counter', () => {
  it('is added by a cashier once the customer accepts the privacy notice, and goes to the core by the contract', () => {
    const customer = created({ ...JUAN, fiscal: FISCAL });

    expect(customer).toMatchObject({ name: 'Juan Pérez', phone: '5512345678', revision: 1, privacyNoticeVersion: 1, erased: false });
    const queued = operations();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload).toMatchObject({ customerId: customer.id, revision: 1, savedBy: cashier.id, authorizedBy: null });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: queued })).toEqual([]);
  });

  it('is not saved without the accepted privacy notice', () => {
    expect(book.save({ ...JUAN, privacyAccepted: false })).toEqual({ status: 'privacy_required' });
    expect(book.search('juan', false)).toEqual([]);
    expect(operations()).toEqual([]);
  });

  it('answers field by field when a rule is broken, and saves nothing', () => {
    const result = book.save({ ...JUAN, phone: '12' });

    expect(result).toEqual({ status: 'invalid', errors: [{ field: 'phone', code: 'invalid_format' }] });
    expect(operations()).toEqual([]);
  });

  it('is found by name without accents and by the first digits of the phone, without its personal data', () => {
    const customer = created({ ...JUAN, fiscal: FISCAL, email: 'juan@example.com' });
    created({ ...JUAN, name: 'María López', phone: '3312345678' });

    expect(book.search('JUAN perez', false)).toEqual([
      { id: customer.id, name: 'Juan Pérez', phone: '5512345678', isActive: true, hasFiscal: true },
    ]);
    expect(book.search('55 12', false).map(({ name }) => name)).toEqual(['Juan Pérez']);
    expect(book.search('maria', false).map(({ name }) => name)).toEqual(['María López']);
    expect(JSON.stringify(book.search('', false))).not.toContain('juan@example.com');
  });

  it('writes in the audit log which fields it holds, never their values', () => {
    created({ ...JUAN, fiscal: FISCAL });

    const [line] = auditActions();
    expect(line).toContain('customer.create');
    expect(line).toContain('fiscal');
    expect(line).not.toContain('5512345678');
    expect(line).not.toContain('PEJJ800101AB1');
  });
});

describe('the personal data of a customer', () => {
  it('needs the PIN of an owner for a cashier to read it, and records the refusal', () => {
    const customer = created({ ...JUAN, fiscal: FISCAL });

    expect(book.read({ customerId: customer.id })).toEqual({ status: 'authorization_required' });
    expect(book.read({ customerId: customer.id, ownerPin: '0000' })).toMatchObject({ status: 'wrong_pin' });
    expect(book.read({ customerId: customer.id, ownerPin: '4321' })).toMatchObject({ status: 'found', customer: { fiscal: { rfc: 'PEJJ800101AB1' } } });
    expect(auditActions().some((line) => line.startsWith('customer.read_denied'))).toBe(true);
  });

  it('is changed with the revision the screen saw, by the owner or with the PIN of an owner', () => {
    const customer = created();
    const change: SaveCustomerRequest = { ...JUAN, customerId: customer.id, expectedRevision: 1, email: 'juan@example.com' };

    expect(book.save(change)).toEqual({ status: 'authorization_required' });
    const saved = book.save({ ...change, ownerPin: '4321' });
    expect(saved).toMatchObject({ status: 'saved', customer: { email: 'juan@example.com', revision: 2 } });
    expect(book.save({ ...change, ownerPin: '4321' })).toMatchObject({ status: 'stale', customer: { revision: 2 } });
    expect(operations().map(({ payload }) => payload.revision)).toEqual([1, 2]);
    expect(operations()[1]?.payload).toMatchObject({ savedBy: cashier.id, authorizedBy: owner.id });
    expect(auditActions().at(-1)).toMatch(/^customer\.update: changed email; revision 2/u);
  });

  it('answers unchanged when nothing changed, and writes nothing', () => {
    asOwner();
    const customer = created();

    expect(book.save({ ...JUAN, customerId: customer.id, expectedRevision: 1 })).toMatchObject({ status: 'unchanged' });
    expect(operations()).toHaveLength(1);
  });

  it('is erased for good: no personal data is left and nothing brings it back', () => {
    asOwner();
    const customer = created({ ...JUAN, fiscal: FISCAL, notes: 'Paga los viernes' });

    const result = book.erase({ customerId: customer.id, expectedRevision: 1 });

    expect(result).toMatchObject({
      status: 'erased',
      customer: { name: ERASED_CUSTOMER_NAME, phone: null, email: null, fiscal: null, notes: null, isActive: false, erased: true, revision: 2 },
    });
    expect(book.erase({ customerId: customer.id, expectedRevision: 2 })).toEqual({ status: 'already_erased' });
    expect(book.save({ ...JUAN, customerId: customer.id, expectedRevision: 2 })).toEqual({ status: 'erased' });
    expect(() => store.prepare("UPDATE customer SET phone = '5511111111' WHERE id = ?").run(customer.id)).toThrow(/erased/u);
    expect(() => store.prepare('DELETE FROM customer WHERE id = ?').run(customer.id)).toThrow(/never deleted/u);
    const queued = operations();
    expect(queued[1]?.payload).toMatchObject({ erased: true, phone: null, fiscal: null });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: queued })).toEqual([]);
    expect(book.search('juan', true)).toEqual([]);
  });
});

describe('the copy of the core', () => {
  const state = (change: Partial<CustomerState> = {}): CustomerState => ({
    name: 'Juan Pérez',
    phone: '5512345678',
    email: null,
    fiscal: null,
    notes: null,
    isActive: true,
    erased: false,
    privacyNoticeVersion: 1,
    privacyAcceptedAt: '2026-12-15T10:00:00.000Z',
    revision: 1,
    ...change,
  });

  it('arrives through the pull and is found at the counter', () => {
    const id = uuidV7();
    const applier = new ChangeApplier(store, TENANT, book);

    const outcome = applier.apply(
      parsePullResponse({
        changes: [{ seq: 1, entityType: 'customer', entityId: id, deleted: false, schemaVersion: 1, changedAt: '2026-12-15T10:00:00.000Z', payload: state() }],
        nextCursor: '1',
        hasMore: false,
      }),
    );

    expect(outcome.customersSaved).toBe(1);
    expect(book.summary(id)).toMatchObject({ name: 'Juan Pérez', phone: '5512345678' });
  });

  it('replaces the local copy only with the same or a higher revision, and never brings back an erased customer', () => {
    asOwner();
    const customer = created();
    book.save({ ...JUAN, customerId: customer.id, expectedRevision: 1, notes: 'local' });

    expect(book.applyFromCore(customer.id, state({ name: 'Vieja', revision: 1 }))).toBe(false);
    expect(book.applyFromCore(customer.id, state({ name: 'Del panel', revision: 2 }))).toBe(true);
    expect(book.summary(customer.id)?.name).toBe('Del panel');

    book.erase({ customerId: customer.id, expectedRevision: 2 });
    expect(book.applyFromCore(customer.id, state({ name: 'Regresa', revision: 9 }))).toBe(false);
    expect(book.summary(customer.id)?.name).toBe(ERASED_CUSTOMER_NAME);
  });

  it('a change of a customer made in the panel goes back to the core with the person who saved it', () => {
    asOwner();
    const id = uuidV7();
    book.applyFromCore(id, state());

    book.save({ ...JUAN, customerId: id, expectedRevision: 1, email: 'nuevo@example.com' });

    const queued = operations();
    expect(queued[0]?.payload).toMatchObject({ revision: 2, privacy: { recordedBy: owner.id } });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: queued })).toEqual([]);
  });

  it('refuses a customer tombstone, because a customer is never deleted', () => {
    const applier = new ChangeApplier(store, TENANT, book);

    expect(() =>
      applier.apply({ changes: [{ seq: 1, entityType: 'customer', entityId: uuidV7(), deleted: true }], nextCursor: '1', hasMore: false }),
    ).toThrow(/never deleted/u);
  });
});

describe('the bridge', () => {
  it('keeps only the known fields of a save request', () => {
    const request = parseSaveCustomerRequest({ ...JUAN, extra: 'x', ownerPin: '' });

    expect(request).toEqual({ name: JUAN.name, phone: JUAN.phone, email: null, fiscal: null, notes: null, isActive: true, privacyAccepted: true });
  });

  it('refuses a change without its revision', () => {
    expect(() => parseSaveCustomerRequest({ ...JUAN, customerId: uuidV7() })).toThrow(/revision/u);
  });
});

describe('a sale for a customer', () => {
  it('names the customer in the sale the core receives, keeps it for good and shows in the history', () => {
    const customer = created();
    const sales = new SaleStore(store, TENANT);
    const quantity = quantityOf(1000, 'piece');
    const line: SaleLineToSave = {
      id: uuidV7(),
      productId: uuidV7(),
      productName: 'Martillo',
      quantity,
      unitPriceE4: 1_160_000,
      totals: lineTotals(1_160_000, quantity, taxRateOf('rate', 1600)),
    };
    const { subtotalCents, taxCents, totalCents } = saleTotals([line.totals]);
    const saleId = uuidV7();

    sales.savePendingPayment({ saleId, idempotencyKey: uuidV7(), lines: [line], subtotalCents, taxCents, totalCents, customerId: customer.id });
    sales.markCompleted(saleId, [{ method: 'cash', amountCents: totalCents, reference: null }]);

    const sale = new SyncOutbox(store, TENANT)
      .pending(100)
      .filter(({ type }) => type === 'sale.completed')
      .map(({ attempts: _attempts, ...operation }) => operation);
    expect(sale[0]?.payload).toMatchObject({ saleId, customerId: customer.id });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: sale })).toEqual([]);
    expect(() => store.prepare('UPDATE sale SET customer_id = NULL WHERE id = ?').run(saleId)).toThrow(/never changes/u);
    expect(book.history(customer.id)).toEqual([{ kind: 'sale', id: saleId, folio: 1, at: expect.any(String), totalCents }]);
  });
});
