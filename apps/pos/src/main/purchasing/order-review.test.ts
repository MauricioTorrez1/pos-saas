import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { OrderReviewSchedule } from '../../shared/order-review';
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
import { uuidV7 } from '../uuid-v7';
import { OrderReviewService } from './order-review-service';
import { PurchaseOrderService } from './purchase-order-service';
import { SupplierService } from './supplier-service';

const TENANT = 'tenant-a';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
// Monday 14 December 2026 at 21:00 in Mexico City is already Tuesday in UTC: the review must follow the business.
const MONDAY_NIGHT = Date.parse('2026-12-15T03:00:00Z');
const TUESDAY = Date.parse('2026-12-15T18:00:00Z');
const MONDAYS: OrderReviewSchedule = { weekdays: [1], supplierDays: [], audience: 'owner', moment: 'cash_open' };

let directory: string;
let store: LocalStore;
let auth: AuthService;
let suppliers: SupplierService;
let orders: PurchaseOrderService;
let reviews: OrderReviewService;
let products: ProductService;
let now: number;
let owner: UserSummary;
let cashier: UserSummary;
let tapeId: string;
let cableId: string;
let gloveId: string;
let unsoldId: string;
let plentyId: string;
let central: Supplier;
let north: Supplier;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'order-review-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  const catalog = new ProductCatalog(store, TENANT);
  const reader = new ProductReader(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, new StockStore(store, TENANT), audit, catalog);
  products = new ProductService(store, TENANT, auth, audit, reader, catalog, inventory);
  suppliers = new SupplierService(store, TENANT, auth, audit);
  orders = new PurchaseOrderService(store, TENANT, auth, audit, suppliers, reader, catalog);
  now = MONDAY_NIGHT;
  reviews = new OrderReviewService(store, TENANT, auth, audit, orders, suppliers, reader, () => now);
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');

  tapeId = create('Cinta métrica 5 m', 'piece', 50_000_000, 2_000);
  cableId = create('Cable THW calibre 12', 'meter', null, 3_500);
  gloveId = create('Guante de carnaza', 'piece', 20_000_000, null);
  unsoldId = create('Zapapico', 'piece', 90_000_000, null);
  plentyId = create('Clavo 2 pulgadas', 'piece', 300_000, 500_000);
  central = saved('Ferretera del Centro');
  north = saved('Distribuidora del Norte');
  setLevel(tapeId, 3_000, 10_000);
  setLevel(cableId, 5_000, null);
  setLevel(plentyId, 100_000, null);
  codes(central, tapeId, 'CT-5', 48_000_000);
  codes(north, tapeId, 'N-55', 45_000_000);
  codes(central, cableId, 'CAB-12', null);
  // The glove ran out and still sells; the pickaxe ran out but nobody bought one.
  sell(gloveId, MONDAY_NIGHT - 5 * 86_400_000);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function create(name: string, unit: 'piece' | 'meter', unitCostE6: number | null, stockMilli: number | null): string {
  const result = products.create({ name, unit, unitPriceE4: 125_000, taxRate: SIXTEEN, unitCostE6, barcodes: [], initialStockMilli: stockMilli, isActive: true });
  if (result.status !== 'created') {
    throw new Error(`Could not create ${name}`);
  }
  return result.product.id;
}

function saved(name: string): Supplier {
  const result = suppliers.save({ name, contact: null, notes: null, isActive: true });
  if (result.status !== 'saved') {
    throw new Error(`Expected saved, got ${result.status}`);
  }
  return result.supplier;
}

function setLevel(productId: string, minimumMilli: number, maximumMilli: number | null): void {
  expect(orders.setReorderLevel({ productId, minimumMilli, maximumMilli }).status).toBe('saved');
}

function codes(supplier: Supplier, productId: string, code: string, listCostE6: number | null): void {
  expect(suppliers.setCodes({ supplierId: supplier.id, productId, codes: [{ supplierCode: code, listCostE6, purchaseUnit: null }] }).status).toBe('saved');
}

/** A sale movement straight into the ledger: the review only reads when the product last sold. */
function sell(productId: string, at: number): void {
  store
    .prepare("INSERT INTO stock_movement (id, tenant_id, product_id, type, quantity_milli, unit_cost_e6, source, source_id, occurred_at) VALUES (?, ?, ?, 'sale', -1000, NULL, 'sale', ?, ?)")
    .run(uuidV7(), TENANT, productId, uuidV7(), new Date(at).toISOString());
}

function asCashier(): void {
  auth.logout();
  auth.login(cashier.id, '5555');
}

describe('when the review is asked (E1-70)', () => {
  it('never asks a register that has no days set', () => {
    expect(reviews.status()).toMatchObject({ day: '2026-12-14', weekday: 1, scope: null });
  });

  it('asks on the chosen weekday in the time zone of the business, and not on the next day', () => {
    expect(reviews.saveSchedule({ schedule: MONDAYS }).status).toBe('saved');
    expect(reviews.status()).toMatchObject({ day: '2026-12-14', scope: { kind: 'all' }, finished: false, pendingCount: 3, answeredCount: 0 });
    now = TUESDAY;
    expect(reviews.status()).toMatchObject({ day: '2026-12-15', scope: null });
  });

  it('asks once per day: after «Terminar» the day is finished, and the next Monday asks again', () => {
    reviews.saveSchedule({ schedule: MONDAYS });
    expect(reviews.finish('2026-12-14').status).toBe('finished');
    expect(reviews.status().finished).toBe(true);
    now = MONDAY_NIGHT + 7 * 86_400_000;
    expect(reviews.status()).toMatchObject({ day: '2026-12-21', finished: false });
  });

  it('on the day of one supplier, reviews only the products that supplier carries', () => {
    reviews.saveSchedule({ schedule: { ...MONDAYS, weekdays: [], supplierDays: [{ supplierId: north.id, weekdays: [1] }] } });
    expect(reviews.status()).toMatchObject({ scope: { kind: 'suppliers', supplierIds: [north.id] }, pendingCount: 1 });
    const sheet = reviews.sheet();
    expect(sheet.items.map((item) => item.name)).toEqual(['Cinta métrica 5 m']);
    // That supplier comes first, even though another one is offered too.
    expect(sheet.items[0]!.offers.map((offer) => offer.supplierName)).toEqual(['Distribuidora del Norte', 'Ferretera del Centro']);
  });

  it('lets only an owner change the schedule, or a cashier with the PIN of one, and audits it', () => {
    asCashier();
    expect(reviews.saveSchedule({ schedule: MONDAYS }).status).toBe('authorization_required');
    expect(reviews.saveSchedule({ schedule: MONDAYS, ownerPin: '4321' }).status).toBe('saved');
    expect(reviews.saveSchedule({ schedule: MONDAYS, ownerPin: '4321' }).status).toBe('unchanged');
    const audited = store.prepare("SELECT count(*) AS total FROM audit_log WHERE action = 'order_review.schedule_set'").get() as { total: number };
    expect(audited.total).toBe(1);
    expect(() => reviews.saveSchedule({ schedule: { ...MONDAYS, weekdays: [9] } as unknown as OrderReviewSchedule })).toThrow(RangeError);
  });
});

describe('which products the review goes through (E1-70)', () => {
  it('lists the products at or below their minimum and those without one that ran out but still sell', () => {
    const items = reviews.sheet().items;
    expect(items.map((item) => item.name)).toEqual(['Cable THW calibre 12', 'Cinta métrica 5 m', 'Guante de carnaza']);
    const tape = items.find((item) => item.productId === tapeId)!;
    expect(tape).toMatchObject({ reason: 'low', stockMilli: 2_000, minimumMilli: 3_000, maximumMilli: 10_000, suggestedMilli: 8_000, suggestionBasis: 'to_maximum' });
    // The main supplier is the cheapest one, with its cost with VAT.
    expect(tape.offers[0]).toMatchObject({ supplierName: 'Distribuidora del Norte', listCostE6: 45_000_000, costWithVatE6: 52_200_000 });
    const glove = items.find((item) => item.productId === gloveId)!;
    expect(glove).toMatchObject({ reason: 'out_of_stock', minimumMilli: null, suggestionBasis: 'one_unit', suggestedMilli: 1_000, offers: [] });
    expect(glove.lastSoldAt).not.toBeNull();
    expect(glove.productCostWithVatE6).toBe(23_200_000);
    expect(items.some((item) => item.productId === unsoldId || item.productId === plentyId)).toBe(false);
  });

  it('suggests what was ordered the last time when the product has no maximum', () => {
    const first = orders.save({ supplierId: central.id, notes: null, lines: [{ productId: cableId, supplierCode: 'CAB-12', quantityMilli: 25_000, unitCostE6: null }] });
    expect(first.status).toBe('saved');
    if (first.status === 'saved') {
      expect(orders.markSent({ orderId: first.order.id, expectedRevision: first.order.revision }).status).toBe('sent');
    }
    expect(reviews.sheet().items.find((item) => item.productId === cableId)).toMatchObject({ suggestedMilli: 25_000, suggestionBasis: 'last_order' });
  });

  it('reminds of the missing items customers asked for in the last week', () => {
    store
      .prepare("INSERT INTO missing_item_request (id, tenant_id, description, item_key, quantity, notes, recorded_by, recorded_at) VALUES (?, ?, 'Taquete 1/4', 'taquete 1/4', NULL, NULL, ?, ?)")
      .run(uuidV7(), TENANT, owner.id, new Date(MONDAY_NIGHT - 86_400_000).toISOString());
    expect(reviews.sheet().missingItems).toEqual([{ description: 'Taquete 1/4', timesAsked: 1, lastAskedAt: expect.any(String) }]);
  });
});

describe('answering the review (E1-70)', () => {
  it('«Sí» puts the product on the draft of the supplier with the chosen quantity, like «Pedir más»', () => {
    const result = reviews.answer({ day: '2026-12-14', productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 6_000 });
    expect(result).toMatchObject({ status: 'ordered', supplierName: 'Distribuidora del Norte', answer: { decision: 'order', quantityMilli: 6_000, folio: 1 } });
    const draft = orders.get(result.status === 'ordered' ? result.answer.orderId! : '')!;
    expect(draft).toMatchObject({ status: 'draft', supplierName: 'Distribuidora del Norte' });
    expect(draft.lines).toEqual([expect.objectContaining({ productId: tapeId, quantityMilli: 6_000, supplierCode: 'N-55', unitCostE6: 45_000_000 })]);
  });

  it('remembers the answers of the day, so the review resumes where it was left', () => {
    reviews.saveSchedule({ schedule: MONDAYS });
    reviews.answer({ day: '2026-12-14', productId: cableId, decision: 'skip', supplierId: null, quantityMilli: null });
    expect(reviews.status()).toMatchObject({ pendingCount: 2, answeredCount: 1 });
    expect(reviews.sheet().items.find((item) => item.productId === cableId)!.answer).toMatchObject({ decision: 'skip' });
    now = MONDAY_NIGHT + 7 * 86_400_000;
    expect(reviews.sheet().items.every((item) => item.answer === null)).toBe(true);
  });

  it('answering again changes the draft: another quantity replaces it, another supplier moves it, «No» takes it off', () => {
    const day = '2026-12-14';
    const first = reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 6_000 });
    const northDraft = first.status === 'ordered' ? first.answer.orderId! : '';
    reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 9_000 });
    expect(orders.get(northDraft)!.lines.map((line) => line.quantityMilli)).toEqual([9_000]);

    const moved = reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: central.id, quantityMilli: 9_000 });
    expect(moved.status).toBe('ordered');
    expect(orders.get(northDraft)!.lines).toEqual([]);
    const centralDraft = moved.status === 'ordered' ? moved.answer.orderId! : '';
    expect(orders.get(centralDraft)!.lines.map((line) => line.supplierCode)).toEqual(['CT-5']);

    expect(reviews.answer({ day, productId: tapeId, decision: 'skip', supplierId: null, quantityMilli: null }).status).toBe('skipped');
    expect(orders.get(centralDraft)!.lines).toEqual([]);
  });

  it('asks a cashier for the PIN of an owner to order, and lets them say «No» without it', () => {
    asCashier();
    const day = '2026-12-14';
    expect(reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 1_000 }).status).toBe('authorization_required');
    expect(reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 1_000, ownerPin: '4321' }).status).toBe('ordered');
    expect(reviews.answer({ day, productId: cableId, decision: 'skip', supplierId: null, quantityMilli: null }).status).toBe('skipped');
  });

  it('refuses an answer from a screen left open past midnight', () => {
    now = TUESDAY;
    expect(reviews.answer({ day: '2026-12-14', productId: tapeId, decision: 'skip', supplierId: null, quantityMilli: null })).toEqual({ status: 'day_changed', day: '2026-12-15' });
    expect(reviews.finish('2026-12-14')).toEqual({ status: 'day_changed', day: '2026-12-15' });
  });

  it('refuses «Sí» without a supplier, and a fraction of a piece', () => {
    expect(() => reviews.answer({ day: '2026-12-14', productId: tapeId, decision: 'order', supplierId: null, quantityMilli: 1_000 })).toThrow(RangeError);
    expect(() => reviews.answer({ day: '2026-12-14', productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 1_500 })).toThrow(RangeError);
  });

  it('ends with the drafts by supplier, what was ordered, skipped and left', () => {
    reviews.saveSchedule({ schedule: MONDAYS });
    const day = '2026-12-14';
    reviews.answer({ day, productId: tapeId, decision: 'order', supplierId: north.id, quantityMilli: 8_000 });
    reviews.answer({ day, productId: gloveId, decision: 'order', supplierId: central.id, quantityMilli: 12_000 });
    reviews.answer({ day, productId: cableId, decision: 'skip', supplierId: null, quantityMilli: null });
    const finished = reviews.finish(day);
    expect(finished.status).toBe('finished');
    if (finished.status === 'finished') {
      expect(finished.summary).toMatchObject({ ordered: 2, skipped: 1, unanswered: 0 });
      expect(finished.summary.drafts.map((draft) => [draft.supplierName, draft.addedToday, draft.isDraft])).toEqual([
        ['Distribuidora del Norte', 1, true],
        ['Ferretera del Centro', 1, true],
      ]);
    }
  });
});
