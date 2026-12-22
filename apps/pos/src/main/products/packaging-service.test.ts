import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { SavePackagingRequest } from '../../shared/packaging';
import type { NewProductRequest } from '../../shared/product-admin';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { CashService } from '../cash/cash-service';
import { CashSessionStore } from '../cash/cash-session-store';
import { PendingSales } from '../checkout/pending-sales';
import { ReturnService } from '../returns/return-service';
import { ReturnStore } from '../returns/return-store';
import { toTicketData } from '../checkout/ticket/ticket-data';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { uuidV7 } from '../uuid-v7';
import { PackagingService } from './packaging-service';
import { ProductReader } from './product-reader';
import { ProductService } from './product-service';

const TENANT = 'tenant-a';

let directory: string;
let store: LocalStore;
let auth: AuthService;
let catalog: ProductCatalog;
let reader: ProductReader;
let products: ProductService;
let packagings: PackagingService;
let pending: PendingSales;
let sales: SaleStore;
let owner: UserSummary;
let cashier: UserSummary;
let screwsId: string;
let cash: CashService;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'packaging-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  cash = new CashService(new CashSessionStore(store, TENANT), auth);
  catalog = new ProductCatalog(store, TENANT);
  reader = new ProductReader(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, new StockStore(store, TENANT), audit, catalog);
  products = new ProductService(store, TENANT, auth, audit, reader, catalog, inventory);
  packagings = new PackagingService(store, TENANT, auth, audit, catalog, reader);
  sales = new SaleStore(store, TENANT);
  pending = new PendingSales(catalog, sales, () => ({ cashierId: auth.currentUser()!.id, cashSessionId: cash.openSessionId()! }), { auth, audit });
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  cash.open(0);
  const created = products.create(screws());
  screwsId = created.status === 'created' ? created.product.id : '';
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Screws 1x1 at $0.50 each, with 1,000 in stock. */
function screws(overrides: Partial<NewProductRequest> = {}): NewProductRequest {
  return {
    name: 'Pija 1x1',
    unit: 'piece',
    unitPriceE4: 5_000,
    taxRate: { factor: 'rate', rateBp: 1600 },
    unitCostE6: null,
    barcodes: ['7500000000011'],
    initialStockMilli: 1_000_000,
    isActive: true,
    ...overrides,
  };
}

function packageOf100(overrides: Partial<SavePackagingRequest> = {}): SavePackagingRequest {
  return { productId: screwsId, name: 'Paquete de 100', unitsMilli: 100_000, barcode: 'PAQ-100', packagePriceCents: 4_500, ...overrides };
}

function savedPackagingId(request: SavePackagingRequest = packageOf100()): string {
  const result = packagings.save(request);
  if (result.status !== 'saved') {
    throw new Error(`Expected the packaging to be saved, got ${result.status}`);
  }
  return result.packagings.find((packaging) => packaging.name === request.name)!.id;
}

function stockOfScrews(): number {
  return (store.prepare('SELECT coalesce(sum(quantity_milli), 0) AS total FROM stock_movement WHERE product_id = ?').get(screwsId) as unknown as { total: number }).total;
}

function auditActions(): string[] {
  return (store.prepare("SELECT action FROM audit_log WHERE action LIKE 'product.packaging%' ORDER BY rowid").all() as unknown as { action: string }[]).map((row) => row.action);
}

describe('packagings of a product (E1-71)', () => {
  it('saves a package of 100 with its code and price, and the catalog carries it', () => {
    const packagingId = savedPackagingId();

    expect(catalog.findByCode('7500000000011')?.packagings).toEqual([
      { id: packagingId, productId: screwsId, name: 'Paquete de 100', unitsMilli: 100_000, barcode: 'PAQ-100', packagePriceCents: 4_500 },
    ]);
    expect(catalog.search('pija', 10)[0]?.packagings).toHaveLength(1);
    expect(auditActions()).toEqual(['product.packaging_added']);
  });

  it('finds the product by the code of its package, saying which package was scanned', () => {
    const packagingId = savedPackagingId();

    expect(catalog.findByCode(' PAQ-100 ')).toMatchObject({ id: screwsId, scannedPackagingId: packagingId });
  });

  it('changes a packaging in place and removes it, auditing both', () => {
    const packagingId = savedPackagingId();

    expect(packagings.save(packageOf100({ packagingId, name: 'Bolsa de 100', packagePriceCents: null }))).toMatchObject({
      status: 'saved',
      packagings: [{ id: packagingId, name: 'Bolsa de 100', packagePriceCents: null }],
    });
    expect(packagings.remove({ packagingId })).toEqual({ status: 'removed', packagings: [] });
    expect(auditActions()).toEqual(['product.packaging_added', 'product.packaging_changed', 'product.packaging_removed']);
  });

  it.each([
    ['half a piece', { unitsMilli: 1_500 }, 'enteras'],
    ['one piece', { unitsMilli: 1_000 }, '2 o más'],
    ['no name', { name: '  ' }, 'nombre'],
    ['a price of zero', { packagePriceCents: 0 }, 'mayor que cero'],
  ])('refuses %s and writes nothing', (_description, change, message) => {
    expect(packagings.save(packageOf100(change))).toEqual({ status: 'invalid', message: expect.stringContaining(message) });
    expect(packagings.list(screwsId)).toEqual([]);
  });

  it('refuses two packagings of the same size', () => {
    savedPackagingId();

    expect(packagings.save(packageOf100({ name: 'Otra bolsa', barcode: null }))).toMatchObject({ status: 'invalid', message: expect.stringContaining('ya trae') });
  });

  it('refuses the code of another product, and another product cannot take the code of a package', () => {
    products.create(screws({ name: 'Taquete', barcodes: ['7500000000028'] }));
    expect(packagings.save(packageOf100({ barcode: '7500000000028' }))).toEqual({ status: 'duplicate_code', code: '7500000000028', ownerName: 'Taquete' });
    savedPackagingId();

    expect(products.create(screws({ name: 'Otra pija', barcodes: ['PAQ-100'] }))).toMatchObject({ status: 'duplicate_code', code: 'PAQ-100', productName: 'Pija 1x1' });
  });
});

describe('one barcode for several presentations of a product (E1-85)', () => {
  it('lets a presentation repeat the code of its own product, and the scan offers both, the base unit first', () => {
    const packagingId = savedPackagingId(packageOf100({ barcode: '7500000000011' }));

    expect(catalog.findByCode('7500000000011')).toMatchObject({ id: screwsId, scannedChoices: { includesBase: true, packagingIds: [packagingId] } });
    expect(catalog.findByCode('7500000000011')).not.toHaveProperty('scannedPackagingId');
  });

  it('lets two presentations share a code without the product, and the scan offers only those two', () => {
    const smaller = savedPackagingId(packageOf100({ name: 'Bolsa de 50', unitsMilli: 50_000, barcode: 'BOLSA', packagePriceCents: null }));
    const larger = savedPackagingId(packageOf100({ barcode: 'BOLSA' }));

    expect(catalog.findByCode('BOLSA')).toMatchObject({ id: screwsId, scannedChoices: { includesBase: false, packagingIds: [smaller, larger] } });
  });

  it('still adds a package directly when its code is only its own', () => {
    const packagingId = savedPackagingId();

    expect(catalog.findByCode('PAQ-100')).toMatchObject({ scannedPackagingId: packagingId });
    expect(catalog.findByCode('PAQ-100')).not.toHaveProperty('scannedChoices');
  });

  it('lets the product take the code its presentation already had', () => {
    const packagingId = savedPackagingId();

    const current = reader.detail(screwsId)!;
    const request = {
      productId: screwsId,
      expectedRevision: current.revision,
      name: current.name,
      unit: current.unit,
      taxRate: current.taxRate,
      unitCostE6: current.unitCostE6,
      isActive: true,
      barcodes: [...current.barcodes, 'PAQ-100'],
    };
    expect(products.update(request)).toMatchObject({ status: 'updated' });
    expect(catalog.findByCode('PAQ-100')).toMatchObject({ scannedChoices: { includesBase: true, packagingIds: [packagingId] } });
  });

  it('refuses in the database a packaging code of another product, even if the code skipped the service', () => {
    const otherId = (products.create(screws({ name: 'Taquete', barcodes: ['7500000000028'] })) as { product: { id: string } }).product.id;
    const insert = store.prepare(
      "INSERT INTO product_packaging (id, tenant_id, product_id, name, units_milli, barcode, created_at) VALUES (?, ?, ?, 'Caja', 100000, ?, '2026-12-21T00:00:00.000Z')",
    );

    expect(() => insert.run('p-1', TENANT, screwsId, '7500000000028')).toThrow(/belongs to one product/);
    insert.run('p-2', TENANT, otherId, 'CAJA-T');
    insert.run('p-3', TENANT, screwsId, 'CAJA-P');
    expect(() => store.prepare("UPDATE product_packaging SET barcode = 'CAJA-T' WHERE id = 'p-3'").run()).toThrow(/belongs to one product/);
    insert.run('p-4', TENANT, otherId, '7500000000028');
  });

  it('asks a cashier for the PIN of the owner, and audits the refusal', () => {
    auth.logout();
    auth.login(cashier.id, '5555');

    expect(packagings.save(packageOf100())).toEqual({ status: 'authorization_required' });
    expect(packagings.save(packageOf100({ ownerPin: '4321' })).status).toBe('saved');
    expect(auditActions()).toEqual(['product.packaging_denied', 'product.packaging_added']);
  });
});

describe('selling a package (E1-71)', () => {
  it('charges the package price, keeps the line in pieces and moves 100 pieces of stock', () => {
    const packagingId = savedPackagingId();

    const result = pending.save({ idempotencyKey: uuidV7(), lines: [{ productId: screwsId, quantityMilli: 100_000, packagingId }], expectedTotalCents: 4_500 });

    expect(result.status).toBe('saved');
    if (result.status !== 'saved') {
      return;
    }
    expect(result.sale.lines).toEqual([
      { productName: 'Pija 1x1', quantity: { milli: 100_000, unit: 'piece' }, unitPriceE4: 4_500, totalCents: 4_500, packaging: { name: 'Paquete de 100', unitsMilli: 100_000 } },
    ]);
    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 4_500, reference: null }]);
    expect(stockOfScrews()).toBe(900_000);
    const ticket = toTicketData('Tlapalería', sales.findCompletedSale(result.sale.id)!.sale, {
      folio: 1,
      completedAt: new Date().toISOString(),
      payments: [],
      changeCents: 0,
      isReprint: false,
    } as unknown as Parameters<typeof toTicketData>[2]);
    expect(ticket.lines[0]).toMatchObject({ name: 'Pija 1x1 (1 paquete de 100)', quantity: { milli: 100_000 }, totalCents: 4_500 });
  });

  it('charges a package without its own price at the price of the product', () => {
    const packagingId = savedPackagingId(packageOf100({ packagePriceCents: null, barcode: null }));

    expect(pending.save({ idempotencyKey: uuidV7(), lines: [{ productId: screwsId, quantityMilli: 200_000, packagingId }], expectedTotalCents: 10_000 }).status).toBe('saved');
  });

  it('refuses part of a package, a one-time price on a package, and a package of another product', () => {
    const packagingId = savedPackagingId();
    const save = (line: Parameters<PendingSales['save']>[0]['lines'][number], totalCents: number): string =>
      pending.save({ idempotencyKey: uuidV7(), lines: [line], expectedTotalCents: totalCents }).status;

    expect(save({ productId: screwsId, quantityMilli: 50_000, packagingId }, 2_250)).toBe('catalog_changed');
    expect(save({ productId: screwsId, quantityMilli: 100_000, packagingId, saleUnitPriceE4: 4_000 }, 4_000)).toBe('catalog_changed');
    expect(save({ productId: screwsId, quantityMilli: 100_000, packagingId: uuidV7() }, 4_500)).toBe('catalog_changed');
  });

  it('leaves a past sale as it was when its packaging is removed', () => {
    const packagingId = savedPackagingId();
    const result = pending.save({ idempotencyKey: uuidV7(), lines: [{ productId: screwsId, quantityMilli: 100_000, packagingId }], expectedTotalCents: 4_500 });

    packagings.remove({ packagingId });

    expect(result.status === 'saved' ? pending.list()[0]?.lines[0]?.packaging : null).toEqual({ name: 'Paquete de 100', unitsMilli: 100_000 });
  });
});

describe('selling by the kilo or by the piece (E1-75)', () => {
  /** Concrete nails at $60.00 the kilo with 10 kg in stock, and a piece of 0.012 kg at $1.00. */
  function nailsWithPiece(): { nailsId: string; pieceId: string } {
    const created = products.create(screws({ name: 'Clavo concreto 2"', unit: 'kilogram', unitPriceE4: 600_000, barcodes: ['7500000000075'], initialStockMilli: 10_000 }));
    const nailsId = created.status === 'created' ? created.product.id : '';
    const saved = packagings.save({ productId: nailsId, name: 'Pieza', unitsMilli: 12, barcode: null, packagePriceCents: 100 });
    const pieceId = saved.status === 'saved' ? saved.packagings[0]!.id : '';
    return { nailsId, pieceId };
  }

  function stockOf(productId: string): number {
    return (store.prepare('SELECT coalesce(sum(quantity_milli), 0) AS total FROM stock_movement WHERE product_id = ?').get(productId) as unknown as { total: number }).total;
  }

  it('saves a piece that is a part of the kilo', () => {
    const { pieceId } = nailsWithPiece();

    expect(pieceId).not.toBe('');
  });

  it('charges 25 pieces at $1.00, moves 0.300 kg of stock, prints the count and takes pieces back by their weight', () => {
    const { nailsId, pieceId } = nailsWithPiece();

    const result = pending.save({ idempotencyKey: uuidV7(), lines: [{ productId: nailsId, quantityMilli: 300, packagingId: pieceId }], expectedTotalCents: 2_500 });

    expect(result.status).toBe('saved');
    if (result.status !== 'saved') {
      return;
    }
    expect(result.sale.lines[0]).toMatchObject({ quantity: { milli: 300, unit: 'kilogram' }, unitPriceE4: 833_333, totalCents: 2_500, packaging: { name: 'Pieza', unitsMilli: 12 } });
    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 2_500, reference: null }]);
    expect(stockOf(nailsId)).toBe(9_700);

    const ticket = toTicketData('Tlapalería', sales.findCompletedSale(result.sale.id)!.sale, {
      folio: 1,
      completedAt: new Date().toISOString(),
      payments: [],
      changeCents: 0,
      isReprint: false,
    } as unknown as Parameters<typeof toTicketData>[2]);
    expect(ticket.lines[0]).toMatchObject({ name: 'Clavo concreto 2"', countedAs: { text: '25 × Pieza', priceEachE4: 10_000 }, totalCents: 2_500 });

    const lineId = (store.prepare('SELECT id FROM sale_line WHERE sale_id = ?').get(result.sale.id) as unknown as { id: string }).id;
    const returns = new ReturnService(new ReturnStore(store, TENANT), auth, cash);
    const returned = returns.create({ saleId: result.sale.id, lines: [{ saleLineId: lineId, quantityMilli: 120 }], reason: 'Sobraron 10 clavos', override: true });
    expect(returned).toMatchObject({ status: 'returned', totalCents: 1_000 });
    expect(stockOf(nailsId)).toBe(9_820);
  });

  it('refuses part of a piece', () => {
    const { nailsId, pieceId } = nailsWithPiece();

    expect(pending.save({ idempotencyKey: uuidV7(), lines: [{ productId: nailsId, quantityMilli: 18, packagingId: pieceId }], expectedTotalCents: 150 }).status).toBe('catalog_changed');
  });
});
