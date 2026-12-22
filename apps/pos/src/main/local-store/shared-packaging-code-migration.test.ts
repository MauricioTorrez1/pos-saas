import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalStore } from './local-store';
import { MIGRATIONS } from './migrations';

const TENANT = 'tenant-a';
const SHARED_CODES_MIGRATION = 43;
const CREATED_AT = '2026-12-10T10:00:00.000Z';

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'shared-packaging-code-'));
  databasePath = join(directory, 'pos.db');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A register as the store has it with 0.2.38: nails sold by kilo with a «Pieza» presentation, and a box with its own code. */
function seedBeforeSharedCodes(): void {
  const store = LocalStore.open({ path: databasePath, appVersion: '0.2.38', migrations: MIGRATIONS.filter(({ version }) => version < SHARED_CODES_MIGRATION) });
  try {
    store.transaction((connection) => {
      const insertProduct = connection.prepare(
        "INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, is_active) VALUES (?, ?, ?, ?, ?, 'rate', 1600, 1)",
      );
      insertProduct.run('nails', TENANT, 'Clavo 2"', 'kilogram', 450_000);
      insertProduct.run('screws', TENANT, 'Pija 1x1', 'piece', 5_000);
      const insertCode = connection.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)');
      insertCode.run(TENANT, '0002', 'nails');
      insertCode.run(TENANT, '0003', 'screws');
      const insertPackaging = connection.prepare(
        'INSERT INTO product_packaging (id, tenant_id, product_id, name, units_milli, barcode, package_price_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      insertPackaging.run('nail-piece', TENANT, 'nails', 'Pieza', 12, null, 100, CREATED_AT);
      insertPackaging.run('screw-box', TENANT, 'screws', 'Caja de 100', 100_000, 'CAJA-100', 4_500, CREATED_AT);
    });
  } finally {
    store.close();
  }
}

describe('the migration that lets the presentations of one product share a barcode (E1-85)', () => {
  it('keeps every packaging of a register that had them, and the box still has its own code', () => {
    seedBeforeSharedCodes();
    const store = LocalStore.open({ path: databasePath, appVersion: '0.2.39' });
    try {
      expect(store.prepare('SELECT id, product_id, barcode, units_milli, package_price_cents FROM product_packaging ORDER BY id').all()).toEqual([
        { id: 'nail-piece', product_id: 'nails', barcode: null, units_milli: 12, package_price_cents: 100 },
        { id: 'screw-box', product_id: 'screws', barcode: 'CAJA-100', units_milli: 100_000, package_price_cents: 4_500 },
      ]);
      expect(store.prepare("SELECT name FROM sqlite_master WHERE name = 'product_packaging_barcode'").all()).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('lets the «Pieza» of the nails take the code of the kilo afterwards, and still refuses the code of the screws', () => {
    seedBeforeSharedCodes();
    const store = LocalStore.open({ path: databasePath, appVersion: '0.2.39' });
    try {
      store.prepare("UPDATE product_packaging SET barcode = '0002' WHERE id = 'nail-piece'").run();
      expect(store.prepare("SELECT barcode FROM product_packaging WHERE id = 'nail-piece'").get()).toEqual({ barcode: '0002' });

      expect(() => store.prepare("UPDATE product_packaging SET barcode = '0003' WHERE id = 'nail-piece'").run()).toThrow(/belongs to one product/);
      expect(() => store.prepare("UPDATE product_packaging SET barcode = 'CAJA-100' WHERE id = 'nail-piece'").run()).toThrow(/belongs to one product/);
    } finally {
      store.close();
    }
  });
});
