import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalStore } from './local-store';
import { MIGRATIONS } from './migrations';

const TENANT = 'tenant-a';
const VAT_BASIS_MIGRATION = 28;

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'price-list-vat-'));
  databasePath = join(directory, 'pos.db');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A register as it was before E1-65: two suppliers' lists, one imported «con IVA», and one supplier without settings. */
function seedBeforeVatBasis(): void {
  const store = LocalStore.open({ path: databasePath, appVersion: '1.0.0', migrations: MIGRATIONS.filter(({ version }) => version < VAT_BASIS_MIGRATION) });
  try {
    store.transaction((connection) => {
      const insertSupplier = connection.prepare("INSERT INTO supplier (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, ?, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')");
      insertSupplier.run('with-vat', TENANT, 'Ferretera del Centro');
      insertSupplier.run('without-vat', TENANT, 'Eléctrica del Norte');
      insertSupplier.run('no-settings', TENANT, 'Pinturas del Sur');
      const insertSettings = connection.prepare("INSERT INTO supplier_price_list_settings (tenant_id, supplier_id, column_mapping, costs_include_vat, updated_at) VALUES (?, ?, '{}', ?, '2026-11-18T10:00:00Z')");
      insertSettings.run(TENANT, 'with-vat', 1);
      insertSettings.run(TENANT, 'without-vat', 0);
      const insertItem = connection.prepare(
        "INSERT INTO supplier_catalog_item (id, tenant_id, supplier_id, supplier_code, description, pieces_per_unit_milli, list_cost_e6, list_date, source) VALUES (?, ?, ?, ?, 'Cinta', 1000, 10000000, '2026-11-18', 'file')",
      );
      insertItem.run('i1', TENANT, 'with-vat', 'A-1');
      insertItem.run('i2', TENANT, 'without-vat', 'B-1');
      insertItem.run('i3', TENANT, 'no-settings', 'C-1');
    });
  } finally {
    store.close();
  }
}

describe('the migration that records the VAT basis of the price lists (E1-65)', () => {
  it('gives each item the choice its supplier had at import, and «sin IVA» when there was none', () => {
    seedBeforeVatBasis();
    const store = LocalStore.open({ path: databasePath, appVersion: '1.0.0' });
    try {
      expect(store.prepare('SELECT id, costs_include_vat, list_cost_e6 FROM supplier_catalog_item ORDER BY id').all()).toEqual([
        { id: 'i1', costs_include_vat: 1, list_cost_e6: 10_000_000 },
        { id: 'i2', costs_include_vat: 0, list_cost_e6: 10_000_000 },
        { id: 'i3', costs_include_vat: 0, list_cost_e6: 10_000_000 },
      ]);
      expect(() => store.prepare("UPDATE supplier_catalog_item SET costs_include_vat = 2 WHERE id = 'i1'").run()).toThrow();
    } finally {
      store.close();
    }
  });
});
