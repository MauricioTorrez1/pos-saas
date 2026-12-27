import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { UserStore } from '../auth/user-store';
import { parseCsv } from '../import/eleventa-csv';
import { InventoryService } from '../inventory/inventory-service';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SupplierCatalogService } from '../purchasing/supplier-catalog-service';
import { SupplierService } from '../purchasing/supplier-service';
import { retireRequestOf } from '../../shared/missing-costs';
import { uuidV7 } from '../uuid-v7';
import { MissingCostReader } from './missing-cost-reader';
import { ProductReader } from './product-reader';
import { ProductService } from './product-service';

const TENANT = 'tenant-a';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
const NOW = new Date('2026-12-16T18:00:00.000Z');

let directory: string;
let store: LocalStore;
let products: ProductService;
let suppliers: SupplierService;
let priceLists: SupplierCatalogService;
let owner: UserSummary;
let reader: MissingCostReader;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'missing-cost-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  const auth = new AuthService(new UserStore(store, TENANT));
  const catalog = new ProductCatalog(store, TENANT);
  const audit = new AuditLog(store, TENANT);
  const inventory = new InventoryService(store, TENANT, auth, new StockStore(store, TENANT), audit, catalog);
  products = new ProductService(store, TENANT, auth, audit, new ProductReader(store, TENANT), catalog, inventory);
  suppliers = new SupplierService(store, TENANT, auth, audit);
  priceLists = new SupplierCatalogService(store, TENANT, audit, suppliers);
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  reader = new MissingCostReader(store, TENANT);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function create(name: string, options: { unitCostE6?: number; stockMilli?: number; isActive?: boolean; barcodes?: string[] } = {}): string {
  const result = products.create({
    name,
    unit: 'piece',
    unitPriceE4: 125_000,
    taxRate: SIXTEEN,
    unitCostE6: options.unitCostE6 ?? null,
    barcodes: options.barcodes ?? [],
    initialStockMilli: options.stockMilli ?? null,
    isActive: options.isActive ?? true,
  });
  if (result.status !== 'created') {
    throw new Error(`Could not create ${name}`);
  }
  return result.product.id;
}

/** A movement written straight to the ledger, as a sale or a receipt would leave it. */
function postMovement(productId: string, type: 'sale' | 'purchase', quantityMilli: number, occurredAt: string, unitCostE6: number | null = null): void {
  store
    .prepare('INSERT INTO stock_movement (id, tenant_id, product_id, type, quantity_milli, unit_cost_e6, source, source_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uuidV7(), TENANT, productId, type, quantityMilli, unitCostE6, 'test', uuidV7(), occurredAt);
}

describe('the products without cost (E1-76)', () => {
  it('lists only the active products with no typed cost and no cost in the ledger', () => {
    const tape = create('Cinta de aislar negra');
    create('Taladro con costo', { unitCostE6: 850_000_000 });
    const received = create('Brocha recibida');
    postMovement(received, 'purchase', 5_000, '2026-12-01T10:00:00.000Z', 31_000_000);
    create('Martillo dado de baja', { isActive: false });

    expect(reader.list(NOW).map((product) => product.name)).toEqual(['Cinta de aislar negra']);
    expect(reader.list(NOW)[0]).toEqual({
      productId: tape,
      name: 'Cinta de aislar negra',
      unit: 'piece',
      taxRate: SIXTEEN,
      stockMilli: 0,
      recentSaleCount: 0,
      suggestion: null,
    });
  });

  it('puts first the ones sold in the last 90 days, then the ones with stock, then by name', () => {
    create('Abrazadera sin nada');
    create('Zapapico con existencia', { stockMilli: 3_000 });
    const soldOnce = create('Codo de cobre');
    const soldTwice = create('Silicón transparente');
    const soldLongAgo = create('Bisagra vieja');
    postMovement(soldOnce, 'sale', -1_000, '2026-12-10T10:00:00.000Z');
    postMovement(soldTwice, 'sale', -1_000, '2026-12-11T10:00:00.000Z');
    postMovement(soldTwice, 'sale', -2_000, '2026-12-12T10:00:00.000Z');
    postMovement(soldLongAgo, 'sale', -1_000, '2026-08-01T10:00:00.000Z');

    const listed = reader.list(NOW);

    expect(listed.map((product) => [product.name, product.recentSaleCount, product.stockMilli])).toEqual([
      ['Silicón transparente', 2, -3_000],
      ['Codo de cobre', 1, -1_000],
      ['Zapapico con existencia', 0, 3_000],
      ['Abrazadera sin nada', 0, 0],
      ['Bisagra vieja', 0, -1_000],
    ]);
  });

  it('suggests the cheapest linked supplier price for one base unit, before VAT', () => {
    const tape = create('Cinta de aislar negra');
    for (const [name, cost] of [
      ['Ferretera del Centro', '85.50'],
      ['Distribuidora Norte', '79.00'],
    ] as const) {
      const saved = suppliers.save({ name, contact: null, notes: null, isActive: true });
      if (saved.status !== 'saved') {
        throw new Error('Could not save the supplier');
      }
      const preview = priceLists.preview(saved.supplier.id, 'lista.csv', parseCsv(`supplier_code,description,purchase_unit,pieces_per_unit,cost\nCA-34,Cinta de aislar,Caja,10,${cost}\n`));
      const imported = priceLists.import(
        { token: preview.token, supplierId: saved.supplier.id, mapping: preview.mapping, costsIncludeVat: false, listDate: '2026-12-01', source: 'file' },
        owner.id,
      );
      expect(imported.status).toBe('imported');
      const [item] = priceLists.list({ supplierId: saved.supplier.id, onlyUnlinked: true, text: '' });
      expect(priceLists.link({ itemId: item!.id, productId: tape }, owner.id).status).toBe('linked');
    }

    const [listed] = reader.list(NOW);

    expect(listed?.productId).toBe(tape);
    expect(listed?.suggestion).toEqual({ supplierName: 'Distribuidora Norte', supplierCode: 'CA-34', costE6: 7_900_000, listDate: '2026-12-01' });
  });
});

describe('giving up a product from the review of the costs (ADR 0159)', () => {
  it('gives it up with the request of the product panel: it leaves the list, its codes are freed and it is audited and queued', () => {
    const tape = create('Cinta de aislar negra', { stockMilli: 4_000, barcodes: ['7501234567890'] });
    create('Cable THW calibre 12');
    const detail = products.panelDetail(tape)!;

    const result = products.update(retireRequestOf(detail, null));

    expect(result.status).toBe('updated');
    expect(reader.list(NOW).map((product) => product.name)).toEqual(['Cable THW calibre 12']);
    expect(products.panelDetail(tape)).toMatchObject({ isActive: false, barcodes: [], releasedCodes: ['7501234567890'], stockMilli: 4_000 });
    const audited = store.prepare("SELECT action FROM audit_log WHERE entity_id = ? AND action = 'product.update'").all(tape);
    const queued = store.prepare("SELECT type FROM sync_outbox WHERE type = 'product.updated' AND payload LIKE ?").all(`%${tape}%`);
    expect(audited).toHaveLength(1);
    expect(queued).toHaveLength(1);
  });
});
