import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { agingBucketOf } from '../../shared/supplier-payable';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { CashSessionStore } from '../cash/cash-session-store';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { ProductReader } from '../products/product-reader';
import { ProductService } from '../products/product-service';
import { localDayOf } from '../reports/period';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { PayableBook } from './payable-book';
import { PurchaseOrderService } from './purchase-order-service';
import { parsePaySupplierRequest } from './purchasing-request';
import { PurchaseReceiptService } from './purchase-receipt-service';
import { SupplierService } from './supplier-service';

const TENANT = 'tenant-a';
const DAY_MS = 86_400_000;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let cash: CashSessionStore;
let payables: PayableBook;
let receipts: PurchaseReceiptService;
let orders: PurchaseOrderService;
let owner: UserSummary;
let cashier: UserSummary;
let supplierId: string;
let tapeId: string;
let cableId: string;
let clockMs: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'payable-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  const catalog = new ProductCatalog(store, TENANT);
  const reader = new ProductReader(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  const stock = new StockStore(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, stock, audit, catalog);
  const products = new ProductService(store, TENANT, auth, audit, reader, catalog, inventory);
  const suppliers = new SupplierService(store, TENANT, auth, audit);
  orders = new PurchaseOrderService(store, TENANT, auth, audit, suppliers, reader, catalog);
  clockMs = Date.now();
  cash = new CashSessionStore(store, TENANT);
  payables = new PayableBook(store, TENANT, auth, audit, cash, () => new Date(clockMs));
  receipts = new PurchaseReceiptService(store, TENANT, auth, audit, orders, stock, payables);
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');

  const create = (name: string, taxRate: { factor: 'rate'; rateBp: number }): string => {
    const result = products.create({ name, unit: 'piece', unitPriceE4: 125_000, taxRate, unitCostE6: null, barcodes: [], initialStockMilli: null, isActive: true });
    if (result.status !== 'created') {
      throw new Error(`Could not create ${name}`);
    }
    return result.product.id;
  };
  tapeId = create('Cinta métrica 5 m', { factor: 'rate', rateBp: 1600 });
  cableId = create('Semilla de maíz', { factor: 'rate', rateBp: 0 });
  const supplier = suppliers.save({ name: 'Ferretera del Centro', contact: null, notes: null, isActive: true, paymentTermsDays: 30 });
  if (supplier.status !== 'saved') {
    throw new Error('Could not save the supplier');
  }
  supplierId = supplier.supplier.id;
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Sends an order of both products and receives it, and gives the id of the receipt. */
function receiveGoods(tapeCostE6: number, seedCostE6: number): string {
  const draft = orders.save({
    supplierId,
    notes: null,
    lines: [
      { productId: tapeId, supplierCode: null, quantityMilli: 3_000, unitCostE6: tapeCostE6 },
      { productId: cableId, supplierCode: null, quantityMilli: 1_000, unitCostE6: seedCostE6 },
    ],
  });
  if (draft.status !== 'saved') {
    throw new Error('Could not save the order');
  }
  const sent = orders.markSent({ orderId: draft.order.id, expectedRevision: draft.order.revision });
  if (sent.status !== 'sent') {
    throw new Error('Could not send the order');
  }
  const received = receipts.record({
    orderId: sent.order.id,
    documentFolio: 'FAC-77',
    documentSubtotalCents: null,
    lines: [
      { lineNumber: 1, quantityMilli: 3_000, unitCostE6: tapeCostE6 },
      { lineNumber: 2, quantityMilli: 1_000, unitCostE6: seedCostE6 },
    ],
  });
  if (received.status !== 'recorded') {
    throw new Error('Could not receive the goods');
  }
  // What follows the receipt happens after it.
  clockMs = Date.now() + 1_000;
  return received.receipt.id;
}

function asCashier(): void {
  auth.logout();
  auth.login(cashier.id, '5555');
}

function cashOut(): { amount_cents: number; reason: string }[] {
  return store.prepare("SELECT amount_cents, reason FROM cash_movement WHERE kind = 'out'").all() as unknown as { amount_cents: number; reason: string }[];
}

describe('accounts payable to suppliers (F2-14)', () => {
  it('opens a payable with VAT for each receipt, due the days of credit of the supplier later', () => {
    // 3 × $100.00 at 16 % and 1 × $33.33 at 0 %.
    const receiptId = receiveGoods(100_000_000, 33_330_000);
    const today = localDayOf(Date.now());

    const statement = payables.statement(supplierId);
    expect(statement?.openPayables).toEqual([
      expect.objectContaining({
        receiptId,
        receiptFolio: 1,
        documentFolio: 'FAC-77',
        receivedDay: today,
        dueDay: localDayOf(Date.parse(`${today}T12:00:00Z`) + 30 * DAY_MS),
        amountCents: 34_800 + 3_333,
        paidCents: 0,
        balanceCents: 38_133,
        daysOverdue: -30,
        bucket: 'current',
      }),
    ]);
    expect(statement?.paymentTermsDays).toBe(30);
    const opened = new SyncOutbox(store, TENANT).pending(200).filter((operation) => operation.type === 'supplier_payable.opened');
    expect(opened.map((operation) => operation.payload)).toEqual([{ receiptId, supplierId, amountCents: 38_133, receivedDay: today, dueDay: statement?.openPayables[0]?.dueDay }]);
  });

  it('ages what is owed by the days past due', () => {
    receiveGoods(100_000_000, 0);
    clockMs = Date.now() + 75 * DAY_MS;

    const report = payables.report();
    expect(report.suppliers).toEqual([
      { supplierId, supplierName: 'Ferretera del Centro', buckets: { current: 0, days_1_30: 0, days_31_60: 34_800, days_61_90: 0, over_90: 0 }, balanceCents: 34_800 },
    ]);
    expect(report.balanceCents).toBe(34_800);
    expect(report.totals.days_31_60).toBe(34_800);
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(agingBucketOf)).toEqual(['current', 'days_1_30', 'days_1_30', 'days_31_60', 'days_31_60', 'days_61_90', 'days_61_90', 'over_90']);
  });

  it('pays in cash out of the drawer, so the cut counts it, and by transfer without touching it', () => {
    const receiptId = receiveGoods(100_000_000, 0);
    expect(payables.pay({ receiptId, amountCents: 10_000, method: 'cash', reference: null })).toEqual({ status: 'no_session' });

    cash.open(owner.id, 50_000);
    expect(payables.pay({ receiptId, amountCents: 10_000, method: 'cash', reference: null })).toMatchObject({ status: 'paid', payable: { paidCents: 10_000, balanceCents: 24_800 } });
    expect(payables.pay({ receiptId, amountCents: 20_000, method: 'transfer', reference: ' SPEI 123 ' })).toMatchObject({ status: 'paid', payable: { balanceCents: 4_800 } });
    expect(payables.pay({ receiptId, amountCents: 4_801, method: 'transfer', reference: null })).toEqual({ status: 'over_balance', balanceCents: 4_800 });

    expect(cashOut()).toEqual([{ amount_cents: 10_000, reason: 'Pago a proveedor: REC-0001 de Ferretera del Centro' }]);
    const session = cash.findOpen();
    expect(session === null ? null : cash.totals(session).cashOutCents).toBe(10_000);
    expect(payables.statement(supplierId)?.rows.map(({ kind, description, chargeCents, paymentCents, balanceCents }) => ({ kind, description, chargeCents, paymentCents, balanceCents }))).toEqual([
      { kind: 'receipt', description: 'REC-0001 · PED-0001 · FAC-77', chargeCents: 34_800, paymentCents: 0, balanceCents: 34_800 },
      { kind: 'payment', description: 'Pago en efectivo de REC-0001', chargeCents: 0, paymentCents: 10_000, balanceCents: 24_800 },
      { kind: 'payment', description: 'Pago por transferencia de REC-0001 · SPEI 123', chargeCents: 0, paymentCents: 20_000, balanceCents: 4_800 },
    ]);
  });

  it('leaves a paid receipt out of what is owed', () => {
    const receiptId = receiveGoods(100_000_000, 0);
    payables.pay({ receiptId, amountCents: 34_800, method: 'transfer', reference: null });

    expect(payables.report()).toMatchObject({ suppliers: [], balanceCents: 0 });
    expect(payables.statement(supplierId)).toMatchObject({ openPayables: [], balanceCents: 0 });
    expect(payables.pay({ receiptId: '019a5f2e-7c40-7b1a-9d2e-000000000000', amountCents: 1, method: 'transfer', reference: null })).toEqual({ status: 'not_found' });
    expect(payables.statement('019a5f2e-7c40-7b1a-9d2e-000000000000')).toBeNull();
  });

  it('asks a cashier for the PIN of an owner, and pays nothing without it', () => {
    const receiptId = receiveGoods(100_000_000, 0);
    asCashier();

    expect(payables.pay({ receiptId, amountCents: 1_000, method: 'transfer', reference: null })).toEqual({ status: 'authorization_required' });
    expect(payables.pay({ receiptId, amountCents: 1_000, method: 'transfer', reference: null, ownerPin: '0000' })).toMatchObject({ status: 'wrong_pin' });
    expect(store.prepare('SELECT count(*) AS n FROM supplier_payment').get()).toEqual({ n: 0 });
    expect(payables.pay({ receiptId, amountCents: 1_000, method: 'transfer', reference: null, ownerPin: '4321' })).toMatchObject({ status: 'paid' });
    expect(store.prepare('SELECT paid_by, authorized_by FROM supplier_payment').get()).toEqual({ paid_by: cashier.id, authorized_by: owner.id });
  });

  it('refuses amounts and references out of range', () => {
    const receiptId = receiveGoods(100_000_000, 0);

    expect(() => payables.pay({ receiptId, amountCents: 0, method: 'transfer', reference: null })).toThrow(RangeError);
    expect(() => payables.pay({ receiptId, amountCents: 1.5, method: 'transfer', reference: null })).toThrow(RangeError);
    expect(() => payables.pay({ receiptId, amountCents: 1, method: 'transfer', reference: 'x'.repeat(61) })).toThrow(RangeError);
    expect(() => parsePaySupplierRequest({ receiptId, amountCents: 1, method: 'cheque', reference: null })).toThrow();
    expect(parsePaySupplierRequest({ receiptId, amountCents: 1, method: 'cash', reference: null })).toEqual({ receiptId, amountCents: 1, method: 'cash', reference: null });
  });

  it('keeps payables and payments as they were written, and never pays above the payable', () => {
    const receiptId = receiveGoods(100_000_000, 0);
    payables.pay({ receiptId, amountCents: 1_000, method: 'transfer', reference: null });

    expect(() => store.prepare('UPDATE supplier_payable SET amount_cents = 1').run()).toThrow(/never/i);
    expect(() => store.prepare('DELETE FROM supplier_payment').run()).toThrow(/never/i);
    expect(() =>
      store
        .prepare(
          "INSERT INTO supplier_payment (id, tenant_id, receipt_id, supplier_id, amount_cents, method, reference, cash_movement_id, paid_by, authorized_by, paid_at) VALUES ('p', ?, ?, ?, 99999, 'transfer', NULL, NULL, ?, ?, '2026-12-06T00:00:00.000Z')",
        )
        .run(TENANT, receiptId, supplierId, owner.id, owner.id),
    ).toThrow();
  });

  it('sends payables and payments that meet the contract', () => {
    const receiptId = receiveGoods(100_000_000, 0);
    cash.open(owner.id, 50_000);
    payables.pay({ receiptId, amountCents: 1_000, method: 'cash', reference: null });
    payables.pay({ receiptId, amountCents: 2_000, method: 'transfer', reference: 'SPEI 9' });

    const operations = new SyncOutbox(store, TENANT)
      .pending(200)
      .map(({ attempts: _attempts, ...operation }) => operation);
    expect(operations.filter((operation) => operation.type.startsWith('supplier_'))).toHaveLength(3);
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });
});
