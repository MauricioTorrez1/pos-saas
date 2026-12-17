import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { addToLines, startingCostE6, type ReceivingDraft, type ReceivingDraftContent } from '../../shared/fast-receiving';
import type { PurchaseOrder } from '../../shared/supplier-order';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { CashSessionStore } from '../cash/cash-session-store';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { PackagingService } from '../products/packaging-service';
import { ProductReader } from '../products/product-reader';
import { ProductService } from '../products/product-service';
import { allocateToOrder, FastReceivingService } from './fast-receiving-service';
import { parseReceivingDraftContent, parseSaveReceivingDraftRequest } from './fast-receiving-request';
import { PayableBook } from './payable-book';
import { PurchaseOrderService } from './purchase-order-service';
import { PurchaseReceiptService } from './purchase-receipt-service';
import { SupplierService } from './supplier-service';

const TENANT = 'tenant-a';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let stock: StockStore;
let orders: PurchaseOrderService;
let receipts: PurchaseReceiptService;
let suppliers: SupplierService;
let receiving: FastReceivingService;
let cashier: UserSummary;
let supplierId: string;
let tapeId: string;
let screwId: string;
let glueId: string;
let order: PurchaseOrder;

function newReceiving(receiptService: Pick<PurchaseReceiptService, 'sheet' | 'record'> = receipts): FastReceivingService {
  return new FastReceivingService(store, TENANT, auth, suppliers, orders, receiptService, new ProductReader(store, TENANT), new ProductCatalog(store, TENANT));
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'fast-receiving-'));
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
  receipts = new PurchaseReceiptService(store, TENANT, auth, audit, orders, stock, new PayableBook(store, TENANT, auth, audit, new CashSessionStore(store, TENANT)));
  const owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');

  const create = (name: string, unitCostE6: number | null, barcodes: string[]): string => {
    const result = products.create({ name, unit: 'piece', unitPriceE4: 125_000, taxRate: SIXTEEN, unitCostE6, barcodes, initialStockMilli: null, isActive: true });
    if (result.status !== 'created') {
      throw new Error(`Could not create ${name}`);
    }
    return result.product.id;
  };
  tapeId = create('Cinta métrica 5 m', 50_000_000, ['7501000000011']);
  screwId = create('Pija para madera 1 pulgada', 200_000, ['7501000000028']);
  glueId = create('Pegamento blanco 1 litro', 80_000_000, []);
  const packaging = new PackagingService(store, TENANT, auth, audit, catalog, reader).save({ productId: screwId, name: 'Bolsa de 100', unitsMilli: 100_000, barcode: '7501000000035', packagePriceCents: null });
  if (packaging.status !== 'saved') {
    throw new Error('Could not save the packaging');
  }
  const supplier = suppliers.save({ name: 'Ferretera del Centro', contact: null, notes: null, isActive: true, paymentTermsDays: 30 });
  if (supplier.status !== 'saved') {
    throw new Error('Could not save the supplier');
  }
  supplierId = supplier.supplier.id;
  suppliers.setCodes({ supplierId, productId: glueId, codes: [{ supplierCode: 'PEG-1L', listCostE6: 75_000_000, purchaseUnit: null }] });
  const draft = orders.save({
    supplierId,
    notes: null,
    lines: [
      { productId: tapeId, supplierCode: null, quantityMilli: 10_000, unitCostE6: 50_000_000 },
      { productId: screwId, supplierCode: null, quantityMilli: 300_000, unitCostE6: 200_000 },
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
  receiving = newReceiving();
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function startDraft(orderId: string | null): ReceivingDraft {
  const started = receiving.start({ supplierId, orderId });
  if (started.status !== 'started') {
    throw new Error(`Could not start: ${started.status}`);
  }
  return started.draft;
}

/** Scans like the panel does: finds the code and adds what one scan brings, at the cost a new line starts with. */
function scan(content: ReceivingDraftContent, code: string, times = 1): ReceivingDraftContent {
  const found = receiving.lookup({ supplierId, text: code });
  if (found.status !== 'found') {
    throw new Error(`${code} was not found: ${found.status}`);
  }
  const added = addToLines(content.lines, found.product, found.unitsPerScanMilli * times, startingCostE6(found.product));
  return { ...content, lines: added.lines };
}

function save(draft: ReceivingDraft, content: ReceivingDraftContent): void {
  expect(receiving.saveDraft({ draftId: draft.id, content })).toMatchObject({ status: 'saved' });
}

function withCost(content: ReceivingDraftContent, productId: string, unitCostE6: number): ReceivingDraftContent {
  return { ...content, lines: content.lines.map((line) => (line.productId === productId ? { ...line, unitCostE6 } : line)) };
}

describe('finding what was scanned (E1-77)', () => {
  it('finds a product by its barcode, a package by its own code, a code of the supplier, and offers names', () => {
    expect(receiving.lookup({ supplierId, text: ' 7501000000011 ' })).toMatchObject({ status: 'found', unitsPerScanMilli: 1_000, product: { productId: tapeId, previousCostE6: 50_000_000, taxRate: SIXTEEN } });
    expect(receiving.lookup({ supplierId, text: '7501000000035' })).toMatchObject({ status: 'found', unitsPerScanMilli: 100_000, product: { productId: screwId } });
    expect(receiving.lookup({ supplierId, text: 'PEG-1L' })).toMatchObject({ status: 'found', product: { productId: glueId, supplierCode: 'PEG-1L', listCostE6: 75_000_000 } });
    const byName = receiving.lookup({ supplierId, text: 'pija' });
    expect(byName.status === 'choose' && byName.products.map(({ productId }) => productId)).toEqual([screwId]);
    expect(receiving.lookup({ supplierId, text: 'XYZ-404' })).toEqual({ status: 'unknown' });
  });

  it('links an unknown code to a product as a code of the supplier, keeping its other codes', () => {
    const linked = receiving.linkCode({ supplierId, productId: glueId, code: 'PEG-NUEVO' });

    expect(linked).toMatchObject({ status: 'linked', product: { productId: glueId, supplierCode: 'PEG-NUEVO' } });
    expect(receiving.lookup({ supplierId, text: 'PEG-NUEVO' })).toMatchObject({ status: 'found', product: { productId: glueId } });
    expect(suppliers.linksOfProduct(glueId)[0]?.codes.map(({ supplierCode }) => supplierCode)).toEqual(['PEG-1L', 'PEG-NUEVO']);
  });

  it('asks a cashier for the PIN of the owner to link a code', () => {
    auth.logout();
    auth.login(cashier.id, '5555');

    expect(receiving.linkCode({ supplierId, productId: glueId, code: 'PEG-NUEVO' })).toEqual({ status: 'authorization_required' });
    expect(receiving.linkCode({ supplierId, productId: glueId, code: 'PEG-NUEVO', ownerPin: '4321' })).toMatchObject({ status: 'linked' });
  });
});

describe('a receipt in progress (E1-77)', () => {
  it('lists the open orders of the supplier and starts with the lines of the order at zero', () => {
    expect(receiving.openOrders(supplierId)).toEqual([{ orderId: order.id, folio: order.folio, sentAt: order.sentAt, lineCount: 2, partlyReceived: false }]);

    const draft = startDraft(order.id);

    expect(draft).toMatchObject({ supplierName: 'Ferretera del Centro', orderId: order.id, orderFolio: 1, progress: { createdOrderId: null, mainReceiptId: null, extraReceiptId: null } });
    expect(draft.lines.map(({ productId, orderedMilli, quantityMilli, orderCostE6 }) => ({ productId, orderedMilli, quantityMilli, orderCostE6 }))).toEqual([
      { productId: tapeId, orderedMilli: 10_000, quantityMilli: 0, orderCostE6: 50_000_000 },
      { productId: screwId, orderedMilli: 300_000, quantityMilli: 0, orderCostE6: 200_000 },
    ]);
  });

  it('shows the cost of F10 without VAT when the order line was typed with VAT, with the stock and the sale price (E1-81)', () => {
    // The owner typed in the order the cost of the tape as F10 shows it with VAT: $58.00 for $50.00 without VAT.
    const typedWithVat = orders.save({ supplierId, notes: null, lines: [{ productId: tapeId, supplierCode: null, quantityMilli: 2_000, unitCostE6: 58_000_000 }] });
    if (typedWithVat.status !== 'saved') {
      throw new Error('Could not save the order');
    }
    const sent = orders.markSent({ orderId: typedWithVat.order.id, expectedRevision: typedWithVat.order.revision });
    if (sent.status !== 'sent') {
      throw new Error('Could not send the order');
    }
    stock.post([{ productId: tapeId, type: 'adjustment', quantityMilli: 7_000, source: 'test', sourceId: 'count-1' }]);

    const draft = startDraft(sent.order.id);

    expect(draft.lines).toEqual([
      expect.objectContaining({ productId: tapeId, unitCostE6: 50_000_000, orderCostE6: 50_000_000, previousCostE6: 50_000_000, stockMilli: 7_000, unitPriceE4: 125_000 }),
    ]);
    // The stock and the price are read again with the draft, so a draft that waited shows them as they are now.
    stock.post([{ productId: tapeId, type: 'sale', quantityMilli: -1_000, source: 'test', sourceId: 'sale-1' }]);
    expect(receiving.getDraft(draft.id)?.lines[0]).toMatchObject({ stockMilli: 6_000, unitPriceE4: 125_000 });
  });

  it('keeps what was scanned until it is finished or discarded', () => {
    const draft = startDraft(order.id);
    save(draft, scan(draft, '7501000000011', 3));

    expect(receiving.getDraft(draft.id)?.lines[0]?.quantityMilli).toBe(3_000);
    expect(receiving.listDrafts()).toMatchObject([{ id: draft.id, supplierName: 'Ferretera del Centro', orderFolio: 1, lineCount: 1 }]);
    receiving.discardDraft(draft.id);
    expect(receiving.listDrafts()).toEqual([]);
    expect(receiving.saveDraft({ draftId: draft.id, content: draft })).toEqual({ status: 'not_found' });
  });

  it('refuses an order of another supplier or one that is still a draft', () => {
    const other = suppliers.save({ name: 'Tlapalería Norte', contact: null, notes: null, isActive: true, paymentTermsDays: 0 });
    if (other.status !== 'saved') {
      throw new Error('Could not save the supplier');
    }
    expect(receiving.start({ supplierId: other.supplier.id, orderId: order.id })).toEqual({ status: 'order_not_open' });
    const draftOrder = orders.save({ supplierId, notes: null, lines: [{ productId: glueId, supplierCode: null, quantityMilli: 1_000, unitCostE6: null }] });
    expect(draftOrder.status === 'saved' && receiving.start({ supplierId, orderId: draftOrder.order.id })).toEqual({ status: 'order_not_open' });
  });
});

describe('finishing a receipt (E1-77)', () => {
  it('records what was on the order against it and the rest on an order created while receiving, with what is owed for each', () => {
    const draft = startDraft(order.id);
    let content = scan(draft, '7501000000011', 10);
    content = scan(content, '7501000000035', 2);
    content = withCost(content, screwId, 210_000);
    content = scan(content, 'PEG-1L', 4);
    save(draft, { ...content, documentFolio: 'FAC-9', documentSubtotalCents: 123 });

    const result = receiving.finish({ draftId: draft.id });

    expect(result).toMatchObject({
      status: 'finished',
      receipts: [
        { folio: 1, orderFolio: 1, isCreatedOrder: false, totalCents: 50_000 + 4_200 },
        // The glue starts at its cost in F10, $80.00 (E1-81).
        { folio: 2, orderFolio: 2, isCreatedOrder: true, totalCents: 32_000, differences: [] },
      ],
    });
    expect(result.status === 'finished' && result.receipts[0]?.differences).toEqual([
      { kind: 'short', lineNumber: 2, description: 'Pija para madera 1 pulgada', unit: 'piece', missingMilli: 100_000 },
      { kind: 'cost', lineNumber: 2, description: 'Pija para madera 1 pulgada', estimatedCostE6: 200_000, unitCostE6: 210_000, changeBasisPoints: 500 },
    ]);
    expect(stock.levelOf(tapeId)).toBe(10_000);
    expect(stock.levelOf(screwId)).toBe(200_000);
    expect(stock.levelOf(glueId)).toBe(4_000);
    const created = orders.get(orders.list().find(({ folio }) => folio === 2)!.id);
    expect(created).toMatchObject({ status: 'sent', notes: 'Agregado al recibir PED-0001', supplierId });
    // The invoice covers both receipts, so its subtotal is not compared with either one alone.
    expect(store.prepare('SELECT document_folio, document_subtotal_cents FROM purchase_receipt ORDER BY folio').all()).toEqual([
      { document_folio: 'FAC-9', document_subtotal_cents: null },
      { document_folio: 'FAC-9', document_subtotal_cents: null },
    ]);
    expect(store.prepare('SELECT count(*) AS payables FROM supplier_payable').get()).toEqual({ payables: 2 });
    expect(receiving.listDrafts()).toEqual([]);
  });

  it('receives without an order on an order created while receiving, with the subtotal of the invoice', () => {
    const draft = startDraft(null);
    save(draft, { ...scan(draft, 'PEG-1L', 2), documentSubtotalCents: 16_000 });

    const result = receiving.finish({ draftId: draft.id });

    expect(result).toMatchObject({ status: 'finished', receipts: [{ folio: 1, orderFolio: 2, isCreatedOrder: true, totalCents: 16_000, differences: [] }] });
    expect(orders.get(orders.list().find(({ folio }) => folio === 2)!.id)?.notes).toBe('Recibido sin pedido');
    expect(store.prepare('SELECT document_subtotal_cents FROM purchase_receipt').get()).toEqual({ document_subtotal_cents: 16_000 });
  });

  it('refuses nothing arriving and a line without a cost, and keeps the draft', () => {
    const draft = startDraft(order.id);
    expect(receiving.finish({ draftId: draft.id })).toEqual({ status: 'empty' });

    save(draft, { ...draft, lines: draft.lines.map((line) => ({ ...line, quantityMilli: 1_000, unitCostE6: line.productId === tapeId ? null : line.unitCostE6 ?? 1 })) });
    expect(receiving.finish({ draftId: draft.id })).toEqual({ status: 'missing_cost', productName: 'Cinta métrica 5 m' });
    expect(receiving.getDraft(draft.id)).not.toBeNull();
  });

  it('asks a cashier for the PIN of the owner and records nothing until it is right', () => {
    const draft = startDraft(order.id);
    save(draft, scan(draft, '7501000000011', 1));
    auth.logout();
    auth.login(cashier.id, '5555');

    expect(receiving.finish({ draftId: draft.id })).toEqual({ status: 'authorization_required' });
    expect(receiving.finish({ draftId: draft.id, ownerPin: '0000' })).toMatchObject({ status: 'wrong_pin' });
    expect(stock.levelOf(tapeId)).toBe(0);
    expect(receiving.finish({ draftId: draft.id, ownerPin: '4321' })).toMatchObject({ status: 'finished', receipts: [{ folio: 1 }] });
    expect(stock.levelOf(tapeId)).toBe(1_000);
  });

  it('continues where it stopped after a failure, without receiving anything twice', () => {
    let calls = 0;
    const failingOnce: Pick<PurchaseReceiptService, 'sheet' | 'record'> = {
      sheet: (orderId) => receipts.sheet(orderId),
      record: (request) => {
        calls += 1;
        if (calls === 2) {
          throw new Error('The power went out');
        }
        return receipts.record(request);
      },
    };
    receiving = newReceiving(failingOnce);
    const draft = startDraft(order.id);
    save(draft, scan(scan(draft, '7501000000011', 2), 'PEG-1L', 1));

    expect(() => receiving.finish({ draftId: draft.id })).toThrow('The power went out');
    expect(receiving.getDraft(draft.id)?.progress).toMatchObject({ mainReceiptId: expect.any(String), extraReceiptId: null, createdOrderId: expect.any(String) });

    expect(receiving.finish({ draftId: draft.id })).toMatchObject({ status: 'finished', receipts: [{ folio: 2, isCreatedOrder: true }] });
    expect(stock.levelOf(tapeId)).toBe(2_000);
    expect(stock.levelOf(glueId)).toBe(1_000);
    expect(orders.list().filter(({ status }) => status === 'sent')).toHaveLength(2);
  });
});

describe('spreading what arrived over the lines of the order', () => {
  const line = (lineNumber: number, productId: string, pendingMilli: number) => ({
    lineNumber,
    productId,
    description: 'x',
    supplierCode: null,
    unit: 'piece' as const,
    orderedMilli: pendingMilli,
    receivedMilli: 0,
    pendingMilli,
    estimatedCostE6: null,
  });

  it('fills each line of the product in order and leaves the extra on the last one', () => {
    const lines = [line(1, 'a', 5_000), line(2, 'b', 1_000), line(3, 'a', 2_000)];

    expect(allocateToOrder(lines, [{ productId: 'a', quantityMilli: 9_000, unitCostE6: 10 }])).toEqual([
      { lineNumber: 1, quantityMilli: 5_000, unitCostE6: 10 },
      { lineNumber: 3, quantityMilli: 4_000, unitCostE6: 10 },
    ]);
    expect(allocateToOrder(lines, [{ productId: 'a', quantityMilli: 3_000, unitCostE6: 10 }])).toEqual([{ lineNumber: 1, quantityMilli: 3_000, unitCostE6: 10 }]);
  });
});

describe('the shape of a draft that comes over the bridge', () => {
  it('keeps only the known fields and refuses a product twice or a broken cost', () => {
    const draft = startDraft(order.id);
    const content = scan(draft, '7501000000011');

    expect(parseReceivingDraftContent({ ...content, extra: 1 })).toEqual({ lines: content.lines, documentFolio: '', documentSubtotalCents: null, invoiceTotalCents: null });
    expect(() => parseReceivingDraftContent({ ...content, lines: [content.lines[0], content.lines[0]] })).toThrow(TypeError);
    expect(() => parseReceivingDraftContent({ ...content, lines: [{ ...content.lines[0], unitCostE6: 1.5 }] })).toThrow(TypeError);
    expect(() => parseSaveReceivingDraftRequest({ draftId: 'nope', content })).toThrow(TypeError);
  });
});
