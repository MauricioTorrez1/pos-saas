import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { Supplier } from '../../shared/supplier-order';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { ProductReader } from '../products/product-reader';
import { ProductService } from '../products/product-service';
import { ChangeApplier } from '../sync/change-applier';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { dailyAverageMilli, PurchaseOrderService, suggestedQuantity } from './purchase-order-service';
import { SupplierService } from './supplier-service';

const TENANT = 'tenant-a';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let stock: StockStore;
let suppliers: SupplierService;
let orders: PurchaseOrderService;
let owner: UserSummary;
let cashier: UserSummary;
let tapeId: string;
let cableId: string;
let nailsId: string;
let central: Supplier;
let north: Supplier;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'reorder-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  const catalog = new ProductCatalog(store, TENANT);
  const reader = new ProductReader(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  stock = new StockStore(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, stock, audit, catalog);
  const products = new ProductService(store, TENANT, auth, audit, reader, catalog, inventory);
  suppliers = new SupplierService(store, TENANT, auth, audit);
  orders = new PurchaseOrderService(store, TENANT, auth, audit, suppliers, reader, catalog);
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');

  const create = (name: string, unit: 'piece' | 'meter', unitCostE6: number | null, stockMilli: number | null): string => {
    const result = products.create({ name, unit, unitPriceE4: 125_000, taxRate: SIXTEEN, unitCostE6, barcodes: [], initialStockMilli: stockMilli, isActive: true });
    if (result.status !== 'created') {
      throw new Error(`Could not create ${name}`);
    }
    return result.product.id;
  };
  tapeId = create('Cinta métrica 5 m', 'piece', 52_250_000, 4_000);
  cableId = create('Cable THW calibre 12', 'meter', null, 40_000);
  nailsId = create('Clavo de acero 2 pulgadas', 'piece', 333_333, 1_000);
  central = saved({ name: 'Ferretera del Centro', contact: null, notes: null, isActive: true, paymentTermsDays: 30, leadTimeDays: 3 });
  north = saved({ name: 'Distribuidora del Norte', contact: null, notes: null, isActive: true });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function saved(request: Parameters<SupplierService['save']>[0]): Supplier {
  const result = suppliers.save(request);
  if (result.status !== 'saved') {
    throw new Error(`Expected saved, got ${result.status}`);
  }
  return result.supplier;
}

function asCashier(): void {
  auth.logout();
  auth.login(cashier.id, '5555');
}

function level(productId: string, minimumMilli: number, maximumMilli: number | null, reorderPointMilli: number | null = null): void {
  const result = orders.setReorderLevel({ productId, minimumMilli, reorderPointMilli, maximumMilli });
  if (result.status !== 'saved') {
    throw new Error(`Expected saved, got ${result.status}`);
  }
}

function codes(supplier: Supplier, productId: string, code: string, listCostE6: number | null): void {
  const result = suppliers.setCodes({ supplierId: supplier.id, productId, codes: [{ supplierCode: code, listCostE6, purchaseUnit: null }] });
  if (result.status !== 'saved') {
    throw new Error(`Expected saved, got ${result.status}`);
  }
}

function pending(type: string): { opId: string; deviceSeq: number; type: string; schemaVersion: number; occurredAt: string; payload: Readonly<Record<string, unknown>> }[] {
  return new SyncOutbox(store, TENANT)
    .pending(200)
    .filter((operation) => operation.type === type)
    .map(({ attempts: _attempts, ...operation }) => operation);
}

describe('the terms of a supplier (F2-11)', () => {
  it('keeps the days of credit and of delivery, and sends them to the core inside the contract', () => {
    expect(central).toMatchObject({ paymentTermsDays: 30, leadTimeDays: 3 });
    expect(north).toMatchObject({ paymentTermsDays: 0, leadTimeDays: null });

    const operations = pending('supplier.upserted');
    expect(operations[0]?.payload).toMatchObject({ name: 'Ferretera del Centro', paymentTermsDays: 30, leadTimeDays: 3 });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
  });

  it('keeps the terms a change does not mention, and counts a change of terms alone as a change', () => {
    const renamed = suppliers.save({ supplierId: central.id, expectedRevision: 1, name: central.name, contact: '55 1234', notes: null, isActive: true });
    expect(renamed.status === 'saved' && renamed.supplier).toMatchObject({ paymentTermsDays: 30, leadTimeDays: 3, revision: 2 });

    const shorter = suppliers.save({ supplierId: central.id, expectedRevision: 2, name: central.name, contact: '55 1234', notes: null, isActive: true, leadTimeDays: null });
    expect(shorter.status === 'saved' && shorter.supplier).toMatchObject({ leadTimeDays: null, revision: 3 });

    const same = suppliers.save({ supplierId: central.id, expectedRevision: 3, name: central.name, contact: '55 1234', notes: null, isActive: true, paymentTermsDays: 30 });
    expect(same.status).toBe('unchanged');
  });

  it('refuses days outside 0 to 365 and writes nothing', () => {
    expect(() => saved({ name: 'Otro', contact: null, notes: null, isActive: true, paymentTermsDays: 366 })).toThrow(RangeError);
    expect(() => saved({ name: 'Otro', contact: null, notes: null, isActive: true, leadTimeDays: -1 })).toThrow(RangeError);
    expect(() => saved({ name: 'Otro', contact: null, notes: null, isActive: true, paymentTermsDays: 1.5 })).toThrow(RangeError);
    expect(suppliers.list(true)).toHaveLength(2);
  });

  it('takes a newer supplier from the core, and ignores its own change coming back', () => {
    const applier = new ChangeApplier(store, TENANT);
    const state = { name: 'Ferretera del Centro', contact: 'Lupita', notes: null, isActive: true, paymentTermsDays: 45, leadTimeDays: 5 };

    const older = applier.apply({ changes: [{ seq: 1, entityType: 'supplier', entityId: central.id, deleted: false, payload: { ...state, revision: 1 } }], nextCursor: '1', hasMore: false });
    expect(older.suppliersSaved).toBe(0);
    expect(suppliers.find(central.id)).toMatchObject({ paymentTermsDays: 30, contact: null });

    const newer = applier.apply({ changes: [{ seq: 2, entityType: 'supplier', entityId: central.id, deleted: false, payload: { ...state, revision: 4 } }], nextCursor: '2', hasMore: false });
    expect(newer.suppliersSaved).toBe(1);
    expect(suppliers.find(central.id)).toMatchObject({ paymentTermsDays: 45, leadTimeDays: 5, contact: 'Lupita', revision: 4 });
  });

  it('adds a supplier that only the core knew, but never one whose name another supplier has', () => {
    const applier = new ChangeApplier(store, TENANT);
    const other = '0193a5c0-0000-7000-8000-000000000777';
    const fresh = '0193a5c0-0000-7000-8000-000000000778';
    const base = { contact: null, notes: null, isActive: true, paymentTermsDays: 0, leadTimeDays: null, revision: 1 };

    const outcome = applier.apply({
      changes: [
        { seq: 1, entityType: 'supplier', entityId: other, deleted: false, payload: { ...base, name: 'FERRETERA DEL CENTRO' } },
        { seq: 2, entityType: 'supplier', entityId: fresh, deleted: false, payload: { ...base, name: 'Pinturas Rápidas' } },
      ],
      nextCursor: '2',
      hasMore: false,
    });

    expect(outcome.suppliersSaved).toBe(1);
    expect(suppliers.find(other)).toBeNull();
    expect(suppliers.find(fresh)).toMatchObject({ name: 'Pinturas Rápidas' });
    expect(pending('supplier.upserted')).toHaveLength(2);
  });
});

describe('the reorder point (F2-12)', () => {
  it('suggests at or below the reorder point and fills to the maximum, or to twice the reorder point', () => {
    expect(suggestedQuantity(9_000, 5_000, 20_000, 8_000)).toBeNull();
    expect(suggestedQuantity(8_000, 5_000, 20_000, 8_000)).toBe(12_000);
    expect(suggestedQuantity(8_000, 5_000, null, 8_000)).toBe(8_000);
    expect(suggestedQuantity(5_000, 5_000, null)).toBe(5_000);
    expect(suggestedQuantity(-2_000, 5_000, 20_000, 8_000)).toBe(22_000);
  });

  it('keeps the three levels, audits them and sends them to the core inside the contract', () => {
    level(tapeId, 2_000, 20_000, 5_000);

    const [operation] = pending('reorder_level.set');
    expect(operation?.payload).toEqual({ productId: tapeId, minimumMilli: 2_000, reorderPointMilli: 5_000, maximumMilli: 20_000, savedBy: owner.id, authorizedBy: owner.id });
    expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations: pending('reorder_level.set') })).toEqual([]);
    const audit = store.prepare("SELECT detail FROM audit_log WHERE action = 'reorder_level.set'").get() as unknown as { detail: string };
    expect(audit.detail).toContain('reorder point none -> 5000');
  });

  it('refuses a reorder point below the minimum or a maximum that is not above it', () => {
    expect(() => level(tapeId, 5_000, 20_000, 4_000)).toThrow('at least the minimum');
    expect(() => level(tapeId, 2_000, 5_000, 5_000)).toThrow('above the reorder point');
    expect(() => level(tapeId, 2_000, 20_000, 2_500)).toThrow(RangeError);
    expect(pending('reorder_level.set')).toHaveLength(0);
  });

  it('lists a product in the suggestion of its supplier once it reaches the reorder point, before the minimum', () => {
    codes(central, tapeId, 'CM-5', 50_000_000);
    level(tapeId, 2_000, 20_000, 4_000);

    expect(orders.suggest(central.id).map(({ name, suggestedMilli }) => [name, suggestedMilli])).toEqual([['Cinta métrica 5 m', 16_000]]);
  });
});

describe('the reorder report (F2-12, RF-049)', () => {
  beforeEach(() => {
    level(tapeId, 2_000, 20_000, 5_000);
    level(cableId, 50_000, 100_000);
    level(nailsId, 1_000, 3_000);
  });

  it('groups what is low by the cheapest supplier that has codes for it, and leaves the rest without a supplier', () => {
    codes(central, tapeId, 'CM-5', 50_000_000);
    codes(north, tapeId, 'N-55', 48_000_000);
    codes(central, cableId, 'THW-12', 9_000_000);

    const report = orders.reorderReport();

    expect(report.lowCount).toBe(3);
    expect(report.groups.map(({ supplierName, lines }) => [supplierName, lines.map(({ name }) => name)])).toEqual([
      ['Distribuidora del Norte', ['Cinta métrica 5 m']],
      ['Ferretera del Centro', ['Cable THW calibre 12']],
      [null, ['Clavo de acero 2 pulgadas']],
    ]);
    const [tape] = report.groups[0]!.lines;
    expect(tape).toMatchObject({ supplierCode: 'N-55', unitCostE6: 48_000_000, suggestedMilli: 16_000, urgent: false, lineTotalCents: 76_800 });
    expect(report.groups[1]).toMatchObject({ paymentTermsDays: 30, leadTimeDays: 3, totalCents: 54_000 });
  });

  it('marks as urgent what is at or below the minimum, and puts the products without a supplier last', () => {
    stock.post([{ productId: nailsId, type: 'sale', quantityMilli: -1_000, source: 'test', sourceId: 'sale-1' }]);
    codes(central, tapeId, 'CM-5', null);

    const report = orders.reorderReport();

    expect(report.groups.at(-1)).toMatchObject({ supplierId: null, supplierName: null });
    expect(report.groups.at(-1)!.lines.map(({ name, urgent }) => [name, urgent])).toEqual([
      ['Cable THW calibre 12', true],
      ['Clavo de acero 2 pulgadas', true],
    ]);
    // A supplier without a list cost still brings it, at the cost of the product.
    expect(report.groups[0]!.lines[0]).toMatchObject({ supplierCode: 'CM-5', unitCostE6: 52_250_000 });
  });

  it('says what sold per day over the last 30 days and how many days the stock lasts', () => {
    stock.post([
      { productId: tapeId, type: 'sale', quantityMilli: -1_000, source: 'test', sourceId: 'sale-1' },
      { productId: tapeId, type: 'sale', quantityMilli: -2_000, source: 'test', sourceId: 'sale-2' },
    ]);
    const tape = orders.reorderReport().groups.flatMap(({ lines }) => lines).find(({ productId }) => productId === tapeId);

    expect(tape).toMatchObject({ stockMilli: 1_000, dailySalesMilli: 100, daysOfStock: 10, urgent: true });
    expect(dailyAverageMilli(3_000, 30)).toBe(100);
    expect(dailyAverageMilli(15, 30)).toBe(1);
    expect(dailyAverageMilli(14, 30)).toBe(0);
  });

  it('turns the groups into drafts with the suggested quantities, and fills the draft a supplier already has', () => {
    codes(central, tapeId, 'CM-5', 50_000_000);
    codes(central, cableId, 'THW-12', 9_000_000);
    codes(north, nailsId, 'CL-2', 300_000);
    stock.post([{ productId: nailsId, type: 'sale', quantityMilli: -1_000, source: 'test', sourceId: 'sale-1' }]);
    const existing = orders.save({ supplierId: central.id, notes: 'Urgente', lines: [{ productId: tapeId, supplierCode: 'CM-5', quantityMilli: 3_000, unitCostE6: 50_000_000 }] });
    expect(existing.status).toBe('saved');

    const result = orders.createSuggestedOrders({ supplierIds: [central.id, north.id] });

    expect(result.status).toBe('created');
    const created = result.status === 'created' ? result.orders : [];
    expect(created.map(({ supplierName, added }) => [supplierName, added])).toEqual([
      ['Distribuidora del Norte', 1],
      ['Ferretera del Centro', 1],
    ]);
    const centralDraft = orders.get(created[1]!.orderId)!;
    expect(existing.status === 'saved' && centralDraft.id).toBe(existing.status === 'saved' ? existing.order.id : null);
    expect(centralDraft.notes).toBe('Urgente');
    expect(centralDraft.lines.map(({ description, quantityMilli }) => [description, quantityMilli])).toEqual([
      ['Cinta métrica 5 m', 3_000],
      ['Cable THW calibre 12', 60_000],
    ]);
    expect(orders.get(created[0]!.orderId)!.lines[0]).toMatchObject({ supplierCode: 'CL-2', quantityMilli: 3_000, unitCostE6: 300_000 });
    // A draft is not sent: nothing travels until the owner sends it.
    expect(pending('purchase_order.sent')).toHaveLength(0);
    expect(orders.createSuggestedOrders({ supplierIds: [central.id, north.id] })).toEqual({ status: 'nothing_to_order' });
  });

  it('asks a cashier for the PIN of an owner, once for all the drafts, and writes nothing without it', () => {
    codes(central, cableId, 'THW-12', 9_000_000);
    asCashier();

    expect(orders.createSuggestedOrders({ supplierIds: [central.id] })).toEqual({ status: 'authorization_required' });
    expect(orders.list()).toHaveLength(0);
    const result = orders.createSuggestedOrders({ supplierIds: [central.id], ownerPin: '4321' });
    expect(result.status).toBe('created');
    expect(orders.list()).toHaveLength(1);
  });
});
