import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { costChangeBasisPoints, receivedStateOf } from '../../shared/purchase-receipt';
import type { PurchaseOrder } from '../../shared/supplier-order';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { ProductReader } from '../products/product-reader';
import { ProductService } from '../products/product-service';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { CashSessionStore } from '../cash/cash-session-store';
import { PayableBook } from './payable-book';
import { PurchaseOrderService } from './purchase-order-service';
import { parseRecordReceiptRequest } from './purchasing-request';
import { PurchaseReceiptService } from './purchase-receipt-service';
import { SupplierService } from './supplier-service';

const TENANT = 'tenant-a';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let stock: StockStore;
let reader: ProductReader;
let orders: PurchaseOrderService;
let receipts: PurchaseReceiptService;
let cashier: UserSummary;
let tapeId: string;
let cableId: string;
let order: PurchaseOrder;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'receipt-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  const catalog = new ProductCatalog(store, TENANT);
  reader = new ProductReader(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  stock = new StockStore(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, stock, audit, catalog);
  const products = new ProductService(store, TENANT, auth, audit, reader, catalog, inventory);
  const suppliers = new SupplierService(store, TENANT, auth, audit);
  orders = new PurchaseOrderService(store, TENANT, auth, audit, suppliers, reader, catalog);
  receipts = new PurchaseReceiptService(store, TENANT, auth, audit, orders, stock, new PayableBook(store, TENANT, auth, audit, new CashSessionStore(store, TENANT)));
  const owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');

  const create = (name: string, unit: 'piece' | 'meter', unitCostE6: number | null, stockMilli: number | null): string => {
    const result = products.create({ name, unit, unitPriceE4: 125_000, taxRate: SIXTEEN, unitCostE6, barcodes: [], initialStockMilli: stockMilli, isActive: true });
    if (result.status !== 'created') {
      throw new Error(`Could not create ${name}`);
    }
    return result.product.id;
  };
  tapeId = create('Cinta métrica 5 m', 'piece', 50_000_000, 4_000);
  cableId = create('Cable THW calibre 12', 'meter', null, null);
  const supplier = suppliers.save({ name: 'Ferretera del Centro', contact: null, notes: null, isActive: true, paymentTermsDays: 30 });
  if (supplier.status !== 'saved') {
    throw new Error('Could not save the supplier');
  }
  const draft = orders.save({
    supplierId: supplier.supplier.id,
    notes: null,
    lines: [
      { productId: tapeId, supplierCode: 'CM-5', quantityMilli: 10_000, unitCostE6: 50_000_000 },
      { productId: cableId, supplierCode: null, quantityMilli: 100_000, unitCostE6: 8_000_000 },
    ],
  });
  if (draft.status !== 'saved') {
    throw new Error('Could not save the order');
  }
  const sent = orders.markSent({ orderId: draft.order.id, expectedRevision: draft.order.revision });
  if (sent.status !== 'sent') {
    throw new Error('Could not send the order');
  }
  order = sent.order;
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function asCashier(): void {
  auth.logout();
  auth.login(cashier.id, '5555');
}

function pending(type: string): { opId: string; deviceSeq: number; type: string; schemaVersion: number; occurredAt: string; payload: Readonly<Record<string, unknown>> }[] {
  return new SyncOutbox(store, TENANT)
    .pending(200)
    .filter((operation) => operation.type === type)
    .map(({ attempts: _attempts, ...operation }) => operation);
}

describe('receiving goods against a sent order (F2-13)', () => {
  it('posts a partial receipt to the stock with its real cost, and leaves the rest pending', () => {
    const result = receipts.record({
      orderId: order.id,
      documentFolio: ' FAC-1234 ',
      documentSubtotalCents: 30_000,
      lines: [{ lineNumber: 1, quantityMilli: 6_000, unitCostE6: 52_500_000 }],
    });

    expect(result).toMatchObject({ status: 'recorded', state: 'partial', receipt: { folio: 1, documentFolio: 'FAC-1234', lineCount: 1, totalCents: 31_500 } });
    expect(stock.levelOf(tapeId)).toBe(10_000);
    const sheet = receipts.sheet(order.id);
    expect(sheet.status === 'ready' && sheet.sheet.lines.map(({ receivedMilli, pendingMilli }) => ({ receivedMilli, pendingMilli }))).toEqual([
      { receivedMilli: 6_000, pendingMilli: 4_000 },
      { receivedMilli: 0, pendingMilli: 100_000 },
    ]);
    expect(store.prepare("SELECT type, quantity_milli, unit_cost_e6, source FROM stock_movement WHERE type = 'purchase'").all()).toEqual([
      { type: 'purchase', quantity_milli: 6_000, unit_cost_e6: 52_500_000, source: 'purchase_receipt_line' },
    ]);
    expect(orders.list()[0]?.receivedState).toBe('partial');
  });

  it('flags what came short, over, at another cost, and a document that does not add up, without refusing it', () => {
    const result = receipts.record({
      orderId: order.id,
      documentFolio: null,
      documentSubtotalCents: 100_000,
      lines: [
        { lineNumber: 1, quantityMilli: 8_000, unitCostE6: 47_500_000 },
        { lineNumber: 2, quantityMilli: 102_500, unitCostE6: 8_000_000 },
      ],
    });

    expect(result.status === 'recorded' && result.differences).toEqual([
      { kind: 'short', lineNumber: 1, description: 'Cinta métrica 5 m', unit: 'piece', missingMilli: 2_000 },
      { kind: 'cost', lineNumber: 1, description: 'Cinta métrica 5 m', estimatedCostE6: 50_000_000, unitCostE6: 47_500_000, changeBasisPoints: -500 },
      { kind: 'over', lineNumber: 2, description: 'Cable THW calibre 12', unit: 'meter', extraMilli: 2_500 },
      { kind: 'document', documentSubtotalCents: 100_000, totalCents: 120_000 },
    ]);
    const audit = store.prepare("SELECT detail FROM audit_log WHERE action = 'purchase_receipt.record'").get() as { detail: string };
    expect(audit.detail).toContain('line 1 short by 2000 milli');
  });

  it('completes the order with a second receipt, and the cost of a product with none typed becomes the one received', () => {
    receipts.record({ orderId: order.id, documentFolio: 'REM-1', documentSubtotalCents: null, lines: [{ lineNumber: 1, quantityMilli: 10_000, unitCostE6: 50_000_000 }] });
    const second = receipts.record({ orderId: order.id, documentFolio: 'REM-2', documentSubtotalCents: null, lines: [{ lineNumber: 2, quantityMilli: 100_000, unitCostE6: 8_250_000 }] });

    expect(second).toMatchObject({ status: 'recorded', state: 'complete', receipt: { folio: 2 }, differences: [expect.objectContaining({ kind: 'cost', changeBasisPoints: 313 })] });
    expect(orders.list()[0]?.receivedState).toBe('complete');
    expect(reader.detail(cableId)?.effectiveCostE6).toBe(8_250_000);
    // The typed cost of the tape is the owner's: a receipt never overwrites it.
    expect(reader.detail(tapeId)?.effectiveCostE6).toBe(50_000_000);
  });

  it('sends the receipt to the core inside the contract, after the order it belongs to', () => {
    receipts.record({ orderId: order.id, documentFolio: 'FAC-9', documentSubtotalCents: 50_000, lines: [{ lineNumber: 1, quantityMilli: 10_000, unitCostE6: 50_000_000 }] });

    const operations = [...pending('purchase_order.sent'), ...pending('purchase_receipt.recorded')];
    expect(operations.map(({ type }) => type)).toEqual(['purchase_order.sent', 'purchase_receipt.recorded']);
    expect(operations[1]?.payload).toMatchObject({ orderId: order.id, folio: 1, documentFolio: 'FAC-9', totalCents: 50_000, lines: [{ orderLineNumber: 1, quantityMilli: 10_000 }] });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });

  it('asks a cashier for the PIN of an owner, and writes nothing without it', () => {
    asCashier();

    expect(receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [{ lineNumber: 1, quantityMilli: 1_000, unitCostE6: 50_000_000 }] })).toEqual({
      status: 'authorization_required',
    });
    expect(stock.levelOf(tapeId)).toBe(4_000);
    expect(
      receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [{ lineNumber: 1, quantityMilli: 1_000, unitCostE6: 50_000_000 }], ownerPin: '4321' }),
    ).toMatchObject({ status: 'recorded' });
    expect(stock.levelOf(tapeId)).toBe(5_000);
  });

  it('refuses a draft, an empty receipt, a line the order lacks, a line twice and a fraction of a piece', () => {
    const draft = orders.save({ supplierId: order.supplierId, notes: null, lines: [{ productId: tapeId, supplierCode: null, quantityMilli: 1_000, unitCostE6: null }] });
    const draftId = draft.status === 'saved' ? draft.order.id : '';
    const line = { lineNumber: 1, quantityMilli: 1_000, unitCostE6: 1 };

    expect(receipts.sheet(draftId)).toEqual({ status: 'not_sent' });
    expect(receipts.record({ orderId: draftId, documentFolio: null, documentSubtotalCents: null, lines: [line] })).toEqual({ status: 'not_sent' });
    expect(receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [] })).toEqual({ status: 'empty' });
    expect(() => receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [{ ...line, lineNumber: 9 }] })).toThrow(RangeError);
    expect(() => receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [line, line] })).toThrow(RangeError);
    expect(() => receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [{ ...line, quantityMilli: 1_500 }] })).toThrow();
    expect(stock.levelOf(tapeId)).toBe(4_000);
  });

  it('keeps a receipt as history that not even SQL by hand can change', () => {
    receipts.record({ orderId: order.id, documentFolio: null, documentSubtotalCents: null, lines: [{ lineNumber: 1, quantityMilli: 1_000, unitCostE6: 50_000_000 }] });

    expect(() => store.prepare('UPDATE purchase_receipt SET total_cents = 0').run()).toThrow(/never changes/);
    expect(() => store.prepare('DELETE FROM purchase_receipt_line').run()).toThrow(/never deleted/);
  });
});

describe('the bridge and the arithmetic of a receipt (F2-13)', () => {
  it('reads a receipt from the screen and refuses one with the wrong shape', () => {
    const orderId = '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa1';
    expect(parseRecordReceiptRequest({ orderId, documentFolio: null, documentSubtotalCents: 100, lines: [{ lineNumber: 1, quantityMilli: 1, unitCostE6: 2 }] })).toEqual({
      orderId,
      documentFolio: null,
      documentSubtotalCents: 100,
      lines: [{ lineNumber: 1, quantityMilli: 1, unitCostE6: 2 }],
    });
    expect(() => parseRecordReceiptRequest({ orderId, documentFolio: null, documentSubtotalCents: -1, lines: [] })).toThrow(TypeError);
    expect(() => parseRecordReceiptRequest({ orderId, documentFolio: null, documentSubtotalCents: null, lines: [{ lineNumber: 1, quantityMilli: 0.5, unitCostE6: 2 }] })).toThrow(TypeError);
  });

  it('rounds the change of a cost half away from zero and tells the state of an order', () => {
    expect(costChangeBasisPoints(3_000_000, 3_000_001)).toBe(0);
    expect(costChangeBasisPoints(8_000_000, 8_250_000)).toBe(313);
    expect(costChangeBasisPoints(8_000_000, 7_750_000)).toBe(-313);
    expect(receivedStateOf([{ orderedMilli: 1_000, receivedMilli: 0 }])).toBe('none');
    expect(receivedStateOf([{ orderedMilli: 1_000, receivedMilli: 1_500 }, { orderedMilli: 1_000, receivedMilli: 0 }])).toBe('partial');
    expect(receivedStateOf([{ orderedMilli: 1_000, receivedMilli: 1_000 }])).toBe('complete');
  });
});
