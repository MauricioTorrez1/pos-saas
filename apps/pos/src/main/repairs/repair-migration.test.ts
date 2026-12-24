import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalStore } from '../local-store/local-store';
import { MIGRATIONS } from '../local-store/migrations';

const TENANT = 'tenant-a';
const PAYMENTS_MIGRATION = 47;
const AT = '2026-12-24T16:00:00.000Z';

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'repair-migration-'));
  databasePath = join(directory, 'pos.db');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A register as 0.2.41 leaves it: one repair delivered with its balance charged in cash. */
function seedBeforeRepairPayments(): void {
  const store = LocalStore.open({ path: databasePath, appVersion: '0.2.41', migrations: MIGRATIONS.filter(({ version }) => version < PAYMENTS_MIGRATION) });
  try {
    store.transaction((connection) => {
      connection
        .prepare(
          `INSERT INTO repair_order (id, tenant_id, folio, idempotency_key, customer_name, customer_phone, device, reported_fault, deposit_cents, received_by, received_at)
           VALUES ('order', ?, 'TLAP-RC1-00001', 'key', 'Rosa', '5512345678', 'Taladro', 'No enciende', 0, 'user', ?)`,
        )
        .run(TENANT, AT);
      connection
        .prepare(
          `INSERT INTO repair_status_change (id, tenant_id, order_id, step, from_status, to_status, changed_by, changed_at)
           VALUES ('change', ?, 'order', 1, 'ready', 'delivered', 'user', ?)`,
        )
        .run(TENANT, AT);
      connection
        .prepare(
          `INSERT INTO repair_delivery (id, tenant_id, order_id, change_id, total_cents, deposit_cents, balance_cents, cash_movement_id, warranty_days,
             warranty_until, delivered_by, delivered_at)
           VALUES ('delivery', ?, 'order', 'change', 52000, 0, 52000, 'movement', 30, '2027-01-23', 'user', ?)`,
        )
        .run(TENANT, AT);
    });
  } finally {
    store.close();
  }
}

describe('the migration that pays repairs by card or transfer and links warranty claims (F2-23b, F2-25)', () => {
  it('keeps the deliveries of a register that had them, still append-only, and lets a balance come without a cash movement', () => {
    seedBeforeRepairPayments();
    const store = LocalStore.open({ path: databasePath, appVersion: '0.2.42' });
    try {
      expect(store.prepare('SELECT id, balance_cents, cash_movement_id, warranty_until FROM repair_delivery').all()).toEqual([
        { id: 'delivery', balance_cents: 52000, cash_movement_id: 'movement', warranty_until: '2027-01-23' },
      ]);
      expect(() => store.prepare('UPDATE repair_delivery SET total_cents = 0').run()).toThrow(/never edited/u);
      expect(() => store.prepare('DELETE FROM repair_delivery').run()).toThrow(/never removed/u);
      expect(store.prepare('SELECT warranty_of_order_id FROM repair_order').get()).toEqual({ warranty_of_order_id: null });
      // A cash movement without a balance is still refused.
      expect(() =>
        store
          .prepare(
            `INSERT INTO repair_delivery (id, tenant_id, order_id, change_id, total_cents, deposit_cents, balance_cents, cash_movement_id, warranty_days,
               warranty_until, delivered_by, delivered_at) VALUES ('other', ?, 'order', 'change', 0, 0, 0, 'movement', 0, NULL, 'user', ?)`,
          )
          .run(TENANT, AT),
      ).toThrow(/CHECK/u);
    } finally {
      store.close();
    }
  });
});
