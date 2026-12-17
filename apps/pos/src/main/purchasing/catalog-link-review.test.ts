import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { LINK_REVIEW_CHANNELS, onlyItemOf, takesListCostByDefault } from '../../shared/catalog-link-review';
import type { Supplier } from '../../shared/supplier-order';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { parseCsv } from '../import/eleventa-csv';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { LOCAL_TENANT_ID } from '../local-store/local-tenant';
import { ProductCatalog } from '../local-store/product-catalog';
import { buildFieldRegister, FIELD_PINS } from '../local-store/upgrade/field-register';
import { ProductReader } from '../products/product-reader';
import { parseUpdateProductRequest } from '../products/product-request';
import { ProductService } from '../products/product-service';
import { parseApplyLinksRequest, parseDismissLinkRequest, registerLinkReviewHandlers } from './catalog-link-review-ipc';
import { CatalogLinkReviewService, LINK_REVIEW_OFFERED_SETTING } from './catalog-link-review-service';
import { SupplierCatalogService } from './supplier-catalog-service';
import { SupplierService } from './supplier-service';

const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
/** A list of the supplier, with costs before VAT and a column of barcodes, as E1-66 reads it. */
const CENTRO_LIST = 'codigo,descripcion,costo,piezas,codigo de barras\nPZ-200,PINZA ELECTRICISTA 8 PULG,200.00,1,7501112223334\nCJ-10,CLAVO 2 PULG CAJA,100.00,10,\nCI-34,CINTA AISLAR NEGRA,15.00,1,7501234567890\n';

interface Services {
  readonly store: LocalStore;
  readonly auth: AuthService;
  readonly products: ProductService;
  readonly reader: ProductReader;
  readonly suppliers: SupplierService;
  readonly catalog: SupplierCatalogService;
  readonly review: CatalogLinkReviewService;
}

function servicesOn(store: LocalStore, tenantId: string): Services {
  const auth = new AuthService(new UserStore(store, tenantId));
  const audit = new AuditLog(store, tenantId);
  const productCatalog = new ProductCatalog(store, tenantId);
  const reader = new ProductReader(store, tenantId);
  const inventory = new InventoryService(store, tenantId, auth, new StockStore(store, tenantId), audit, productCatalog);
  const suppliers = new SupplierService(store, tenantId, auth, audit);
  const catalog = new SupplierCatalogService(store, tenantId, audit, suppliers);
  const products = new ProductService(store, tenantId, auth, audit, reader, productCatalog, inventory, catalog);
  return { store, auth, products, reader, suppliers, catalog, review: new CatalogLinkReviewService(store, tenantId, catalog, products) };
}

let directory: string;
let services: Services;
let owner: UserSummary;
let centro: Supplier;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'catalog-link-review-'));
  services = servicesOn(LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' }), 'tenant-a');
  owner = services.auth.setupOwner('Mauricio', '4321');
  services.auth.login(owner.id, '4321');
  centro = supplierNamed('Ferretera del Centro');
});

afterEach(() => {
  services.store.close();
  rmSync(directory, { recursive: true, force: true });
});

function supplierNamed(name: string): Supplier {
  const saved = services.suppliers.save({ name, contact: null, notes: null, isActive: true });
  if (saved.status !== 'saved') {
    throw new Error(`Could not save ${name}`);
  }
  return saved.supplier;
}

function importFor(supplier: Supplier, text: string): void {
  const preview = services.catalog.preview(supplier.id, 'lista.csv', parseCsv(text));
  const result = services.catalog.import({ token: preview.token, supplierId: supplier.id, mapping: preview.mapping, costsIncludeVat: false, listDate: '2026-12-01', source: 'file' }, owner.id);
  expect(result.status).toBe('imported');
}

/** Adds a product the way the register did before E1-66: with no question about the lists. */
function createProduct(name: string, barcodes: string[], unitCostE6: number | null = 180_000_000): string {
  const result = services.products.create({ name, unit: 'piece', unitPriceE4: 3_500_000, taxRate: SIXTEEN, unitCostE6, barcodes, initialStockMilli: null, isActive: true });
  if (result.status !== 'created') {
    throw new Error(result.status);
  }
  return result.product.id;
}

function rows<Row>(sql: string, ...values: string[]): Row[] {
  return services.store.prepare(sql).all(...values) as unknown as Row[];
}

function count(sql: string, ...values: string[]): number {
  return (services.store.prepare(sql).get(...values) as unknown as { total: number }).total;
}

describe('the products that a list has by their code (E1-79)', () => {
  it('lists a product created after the list, by the barcode of the list and by the supplier code, with its cost today', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', ['7501112223334']);
    const nails = createProduct('Clavo 2"', ['cj-10'], null);

    const candidates = services.review.candidates();

    expect(candidates.map((candidate) => candidate.productName)).toEqual(['Clavo 2"', 'Pinza Truper']);
    expect(candidates[1]).toMatchObject({ productId: pliers, currentCostE6: 180_000_000, matchedCodes: ['7501112223334'], linkedSuppliers: [], taxRate: SIXTEEN });
    expect(candidates[1]?.items).toMatchObject([{ supplierCode: 'PZ-200', baseUnitCostE6: 200_000_000 }]);
    expect(candidates[0]).toMatchObject({ productId: nails, currentCostE6: null, matchedCodes: ['cj-10'] });
    expect(candidates[0]?.items).toMatchObject([{ supplierCode: 'CJ-10', baseUnitCostE6: 10_000_000 }]);
    expect(candidates.every((candidate) => takesListCostByDefault(candidate) && onlyItemOf(candidate) !== null)).toBe(true);
  });

  it('leaves out the items already linked, the ones of a supplier given up and the products given up', () => {
    // The tape exists before the list, so the import links it by its barcode.
    const tape = createProduct('Cinta de aislar', ['7501234567890']);
    importFor(centro, CENTRO_LIST);
    expect(services.catalog.list({ supplierId: centro.id, onlyUnlinked: false, text: 'cinta' })).toMatchObject([{ productId: tape }]);
    const pliers = createProduct('Pinza Truper', ['PZ-200']);
    expect(services.review.candidates().map((candidate) => candidate.productId)).toEqual([pliers]);

    const current = services.reader.detail(pliers)!;
    services.products.update({ productId: pliers, expectedRevision: current.revision, name: current.name, unit: current.unit, taxRate: current.taxRate, unitCostE6: current.unitCostE6, isActive: false, barcodes: current.barcodes });
    expect(services.review.candidates()).toEqual([]);

    createProduct('Pinza nueva', ['PZ-200']);
    expect(services.review.candidates()).toHaveLength(1);
    expect(services.suppliers.save({ supplierId: centro.id, expectedRevision: centro.revision, name: centro.name, contact: null, notes: null, isActive: false }).status).toBe('saved');
    expect(services.review.candidates()).toEqual([]);
  });

  it('shows every list that has the code with none chosen, and the suppliers a product already has', () => {
    importFor(centro, CENTRO_LIST);
    const north = supplierNamed('Eléctrica del Norte');
    importFor(north, 'codigo,descripcion,costo\n7501112223334,PINZA ELECTRICISTA 8,190.00\nMR-16,MARTILLO 16 OZ,95.00\n');
    const pliers = createProduct('Pinza Truper', ['7501112223334']);
    const hammer = createProduct('Martillo', ['MR-16']);
    // The hammer already buys from the Centro, typed in the supplier screen (E1-44).
    expect(services.suppliers.setCodes({ supplierId: centro.id, productId: hammer, codes: [{ supplierCode: 'MART-16', listCostE6: 90_000_000, purchaseUnit: null }] }).status).toBe('saved');

    const [hammerCandidate, pliersCandidate] = services.review.candidates();

    expect(pliersCandidate?.productId).toBe(pliers);
    expect(pliersCandidate?.items.map((item) => item.supplierName)).toEqual(['Eléctrica del Norte', 'Ferretera del Centro']);
    expect(onlyItemOf(pliersCandidate!)).toBeNull();
    expect(hammerCandidate).toMatchObject({ productId: hammer, linkedSuppliers: ['Ferretera del Centro'] });
    expect(takesListCostByDefault(hammerCandidate!)).toBe(false);
  });

  it('links with the cost of the list in one transaction: the cost with its audit entry and operation, and the item', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', ['7501112223334']);
    const before = services.reader.detail(pliers)!;
    const [candidate] = services.review.candidates();

    const result = services.review.apply([{ productId: pliers, itemId: candidate!.items[0]!.id, takeCost: true }]);

    expect(result).toEqual({ status: 'applied', linkedCount: 1, costChangedCount: 1, goneCount: 0 });
    const after = services.reader.detail(pliers)!;
    expect(after.unitCostE6).toBe(200_000_000);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(services.catalog.list({ supplierId: centro.id, onlyUnlinked: false, text: 'pinza' })).toMatchObject([{ productId: pliers, linkOrigin: 'supplier_code' }]);
    expect(services.suppliers.linksOfProduct(pliers)).toMatchObject([{ supplierId: centro.id, codes: [{ supplierCode: 'PZ-200', listCostE6: 200_000_000 }] }]);
    expect(rows<{ action: string; detail: string }>("SELECT action, detail FROM audit_log WHERE entity_id IN (?, ?) AND action IN ('product.update', 'supplier_catalog.link') ORDER BY rowid", pliers, centro.id)).toEqual([
      { action: 'product.update', detail: expect.stringContaining('Pinza Truper: cost $180.00 -> $200.00 from the list of Ferretera del Centro of 2026-12-01') },
      { action: 'supplier_catalog.link', detail: expect.stringContaining('PZ-200 (PINZA ELECTRICISTA 8 PULG) of the list of 2026-12-01 tied to the product Pinza Truper') },
    ]);
    expect(count("SELECT count(*) AS total FROM sync_outbox WHERE type = 'product.updated' AND payload LIKE ?", `%${pliers}%`)).toBe(1);
    expect(services.review.candidates()).toEqual([]);
  });

  it('links without touching the cost when asked, and writes nothing of the product then', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', ['PZ-200']);
    const before = services.reader.detail(pliers)!;
    const [candidate] = services.review.candidates();

    expect(services.review.apply([{ productId: pliers, itemId: candidate!.items[0]!.id, takeCost: false }])).toEqual({ status: 'applied', linkedCount: 1, costChangedCount: 0, goneCount: 0 });
    expect(services.reader.detail(pliers)).toMatchObject({ unitCostE6: 180_000_000, revision: before.revision });
    expect(count("SELECT count(*) AS total FROM audit_log WHERE action = 'product.update' AND entity_id = ?", pliers)).toBe(0);
    expect(count("SELECT count(*) AS total FROM supplier_catalog_item WHERE product_id = ?", pliers)).toBe(1);
  });

  it('counts the links whose item was taken or whose product was given up, and still writes the rest', () => {
    importFor(centro, CENTRO_LIST);
    const first = createProduct('Pinza Truper', ['PZ-200']);
    const nails = createProduct('Clavo 2"', ['CJ-10']);
    const [nailsCandidate, pliersCandidate] = services.review.candidates();
    const pliersItem = pliersCandidate!.items[0]!.id;
    // Someone else linked the item meanwhile, from the panel of another product with the same code.
    const second = createProduct('Pinza otra', []);
    expect(services.products.linkToCatalogItem(second, pliersItem, false)).toEqual({ status: 'linked', costChanged: false });

    const result = services.review.apply([
      { productId: first, itemId: pliersItem, takeCost: true },
      { productId: nails, itemId: nailsCandidate!.items[0]!.id, takeCost: true },
    ]);

    expect(result).toEqual({ status: 'applied', linkedCount: 1, costChangedCount: 1, goneCount: 1 });
    expect(services.reader.detail(first)?.unitCostE6).toBe(180_000_000);
    expect(services.reader.detail(nails)?.unitCostE6).toBe(10_000_000);
  });

  it('remembers «No vincular» by supplier and code, even after the list is imported again, and only for that product', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', ['PZ-200']);
    const [candidate] = services.review.candidates();

    services.review.dismiss({ productId: pliers, itemIds: candidate!.items.map((item) => item.id) }, owner.id);

    expect(services.review.candidates()).toEqual([]);
    importFor(centro, CENTRO_LIST);
    expect(services.review.candidates()).toEqual([]);
    expect(rows('SELECT product_id, supplier_id, supplier_code FROM supplier_catalog_link_dismissal')).toEqual([{ product_id: pliers, supplier_id: centro.id, supplier_code: 'PZ-200' }]);
    expect(count("SELECT count(*) AS total FROM audit_log WHERE action LIKE 'supplier_catalog.%' AND detail LIKE '%Pinza Truper%'")).toBe(0);
    // The item is still free for another product.
    expect(services.catalog.codeMatches('PZ-200')).toHaveLength(1);
  });

  it('offers the review once: the count until it is marked as offered, then nothing', () => {
    expect(services.review.notice()).toEqual({ candidateCount: 0 });
    importFor(centro, CENTRO_LIST);
    createProduct('Pinza Truper', ['PZ-200']);
    createProduct('Clavo 2"', ['CJ-10']);
    expect(services.review.notice()).toEqual({ candidateCount: 2 });

    services.review.markOffered();

    expect(services.review.notice()).toEqual({ candidateCount: 0 });
    expect(rows<{ name: string }>('SELECT name FROM register_setting WHERE name = ?', LINK_REVIEW_OFFERED_SETTING)).toHaveLength(1);
    expect(services.review.candidates()).toHaveLength(2);
  });
});

describe('a code added in the panel F10 (E1-79)', () => {
  it('links the product with the changes when the panel sends the item, in one save', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', []);
    const current = services.reader.detail(pliers)!;
    const [item] = services.catalog.codeMatches('7501112223334');

    const result = services.products.update({
      productId: pliers,
      expectedRevision: current.revision,
      name: current.name,
      unit: current.unit,
      taxRate: current.taxRate,
      unitCostE6: item!.baseUnitCostE6,
      isActive: true,
      barcodes: ['7501112223334'],
      catalogItemId: item!.id,
    });

    expect(result).toMatchObject({ status: 'updated', product: { unitCostE6: 200_000_000, barcodes: ['7501112223334'] } });
    expect(services.catalog.list({ supplierId: centro.id, onlyUnlinked: false, text: 'pinza' })).toMatchObject([{ productId: pliers, linkOrigin: 'supplier_code' }]);
    expect(count("SELECT count(*) AS total FROM audit_log WHERE action = 'supplier_catalog.link' AND detail LIKE '%tied to the product Pinza Truper%'")).toBe(1);
  });

  it('saves a link alone, without another change, and keeps the revision', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', ['PZ-200']);
    const current = services.reader.detail(pliers)!;
    const [item] = services.catalog.codeMatches('PZ-200');
    const request = { productId: pliers, expectedRevision: current.revision, name: current.name, unit: current.unit, taxRate: current.taxRate, unitCostE6: current.unitCostE6, isActive: true, barcodes: current.barcodes };

    expect(services.products.update(request).status).toBe('unchanged');
    expect(services.products.update({ ...request, catalogItemId: item!.id })).toMatchObject({ status: 'updated', product: { revision: current.revision } });
    expect(count('SELECT count(*) AS total FROM supplier_catalog_item WHERE product_id = ?', pliers)).toBe(1);
  });

  it('writes nothing when the item was taken since the question', () => {
    importFor(centro, CENTRO_LIST);
    const pliers = createProduct('Pinza Truper', []);
    const [item] = services.catalog.codeMatches('PZ-200');
    createProduct('Otra pinza', ['PZ-200']);
    services.review.apply([{ productId: services.review.candidates()[0]!.productId, itemId: item!.id, takeCost: false }]);
    const current = services.reader.detail(pliers)!;

    const result = services.products.update({ productId: pliers, expectedRevision: current.revision, name: 'Pinza cambiada', unit: current.unit, taxRate: current.taxRate, unitCostE6: current.unitCostE6, isActive: true, barcodes: [], catalogItemId: item!.id });

    expect(result).toEqual({ status: 'catalog_item_gone' });
    expect(services.reader.detail(pliers)?.name).toBe('Pinza Truper');
  });

  it('reads the item the panel sends over the bridge as a UUID', () => {
    const base = { productId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d8e', expectedRevision: 1, name: 'Pinza', unit: 'piece', taxRate: SIXTEEN, unitCostE6: null, isActive: true, barcodes: [] };
    expect(parseUpdateProductRequest({ ...base, catalogItemId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d01' })).toMatchObject({ catalogItemId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d01' });
    expect(parseUpdateProductRequest(base)).not.toHaveProperty('catalogItemId');
    expect(() => parseUpdateProductRequest({ ...base, catalogItemId: 'nope' })).toThrow(TypeError);
  });
});

describe('the bridge of the review', () => {
  const ITEM = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d01';
  const PRODUCT = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d02';

  it('checks the links and the items it receives', () => {
    expect(parseApplyLinksRequest({ decisions: [{ productId: PRODUCT, itemId: ITEM, takeCost: true, extra: 1 }] })).toEqual({ decisions: [{ productId: PRODUCT, itemId: ITEM, takeCost: true }] });
    expect(() => parseApplyLinksRequest({ decisions: [] })).toThrow(TypeError);
    expect(() => parseApplyLinksRequest({ decisions: [{ productId: PRODUCT, itemId: ITEM }] })).toThrow(TypeError);
    expect(() => parseApplyLinksRequest({ decisions: Array.from({ length: 501 }, () => ({ productId: PRODUCT, itemId: ITEM, takeCost: true })) })).toThrow(TypeError);
    expect(parseDismissLinkRequest({ productId: PRODUCT, itemIds: [ITEM] })).toEqual({ productId: PRODUCT, itemIds: [ITEM] });
    expect(() => parseDismissLinkRequest({ productId: PRODUCT, itemIds: ['x'] })).toThrow(TypeError);
  });

  it('answers only the owner', () => {
    const handlers = new Map<string, (argument: unknown, user: UserSummary) => unknown>();
    registerLinkReviewHandlers((channel, respond) => handlers.set(channel, respond), (message) => new Error(message), services.review);
    expect([...handlers.keys()].sort()).toEqual(Object.values(LINK_REVIEW_CHANNELS).sort());
    const list = handlers.get(LINK_REVIEW_CHANNELS.listLinkCandidates)!;
    expect(list(undefined, owner)).toEqual([]);
    expect(() => list(undefined, { ...owner, role: 'cashier' })).toThrow('Only the owner links the products to the price lists');
  });
});

describe('a store from before the links existed (0.2.15)', () => {
  it('upgrades without linking anything, and offers the products whose code its lists already had', () => {
    services.store.close();
    const path = join(directory, 'field.db');
    buildFieldRegister(path, '0.2.15');
    // Lists imported before the products that the owner added later with the same codes, as E1-42 did without asking.
    const old = new DatabaseSync(path);
    const idOf = (sql: string, value: string): string => (old.prepare(sql).get(value) as { id: string }).id;
    const truper = idOf('SELECT id FROM supplier WHERE name = ?', 'Truper Ferretera del Centro');
    const electric = idOf('SELECT id FROM supplier WHERE name = ?', 'Distribuidora Eléctrica');
    const nails = idOf('SELECT product_id AS id FROM product_barcode WHERE code = ?', '2000000000021');
    const thinner = idOf('SELECT product_id AS id FROM product_barcode WHERE code = ?', '7501000123456');
    const insertItem = old.prepare(`
      INSERT INTO supplier_catalog_item (id, tenant_id, supplier_id, supplier_code, description, purchase_unit, pieces_per_unit_milli, list_cost_e6, product_id, link_origin, list_date, source)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, '2026-11-01', 'file')
    `);
    insertItem.run('01930000-0000-7000-8000-00000000f001', LOCAL_TENANT_ID, truper, '2000000000021', 'CLAVO ESTANDAR 2 PULG KG', 1_000, 25_000_000);
    insertItem.run('01930000-0000-7000-8000-00000000f002', LOCAL_TENANT_ID, truper, '7501000123456', 'THINNER ESTANDAR LITRO', 1_000, 19_500_000);
    insertItem.run('01930000-0000-7000-8000-00000000f003', LOCAL_TENANT_ID, electric, '7501000123456', 'THINNER STD 1 L', 1_000, 20_000_000);
    const linksBefore = old.prepare('SELECT id, product_id, link_origin FROM supplier_catalog_item ORDER BY id').all();
    const ownerId = (old.prepare("SELECT id FROM app_user WHERE role = 'owner'").get() as { id: string }).id;
    old.close();

    services = servicesOn(LocalStore.open({ path, appVersion: '0.2.40' }), LOCAL_TENANT_ID);
    services.auth.login(ownerId, FIELD_PINS.owner);

    // The upgrade only adds the empty table of declined links: no item is linked and no cost changes by itself.
    expect(rows('SELECT id, product_id, link_origin FROM supplier_catalog_item ORDER BY id')).toEqual(linksBefore);
    expect(count('SELECT count(*) AS total FROM supplier_catalog_link_dismissal')).toBe(0);
    expect(services.review.notice()).toEqual({ candidateCount: 2 });
    const candidates = services.review.candidates();
    expect(candidates.map((candidate) => [candidate.productId, candidate.items.length])).toEqual([
      [nails, 1],
      [thinner, 2],
    ]);
    expect(candidates[0]).toMatchObject({ unit: 'kilogram', currentCostE6: 27_350_000, linkedSuppliers: [] });

    const result = services.review.apply([{ productId: nails, itemId: candidates[0]!.items[0]!.id, takeCost: true }]);

    expect(result).toEqual({ status: 'applied', linkedCount: 1, costChangedCount: 1, goneCount: 0 });
    expect(services.reader.detail(nails)?.unitCostE6).toBe(25_000_000);
    expect(services.review.candidates().map((candidate) => candidate.productId)).toEqual([thinner]);
  });
});
