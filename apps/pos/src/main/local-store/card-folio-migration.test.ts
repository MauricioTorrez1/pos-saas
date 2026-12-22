import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CardFolioBook } from './card-folio-book';
import { LocalStore } from './local-store';
import { MIGRATIONS } from './migrations';

const TENANT = 'tenant-a';
const CARD_FOLIO_MIGRATION = 44;
const AT = '2026-12-10T10:00:00.000Z';

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'card-folio-migration-'));
  databasePath = join(directory, 'pos.db');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A register as the store has it with 0.2.38: one sale paid partly in cash and partly by card, before local folios. */
function seedBeforeCardFolios(): void {
  const store = LocalStore.open({ path: databasePath, appVersion: '0.2.38', migrations: MIGRATIONS.filter(({ version }) => version < CARD_FOLIO_MIGRATION) });
  try {
    store.transaction((connection) => {
      connection
        .prepare(
          "INSERT INTO sale (id, tenant_id, idempotency_key, status, subtotal_cents, tax_cents, total_cents, occurred_at) VALUES ('old-sale', ?, 'old-key', 'pending_payment', 10000, 1600, 11600, ?)",
        )
        .run(TENANT, AT);
      const insertPayment = connection.prepare('INSERT INTO payment (id, tenant_id, sale_id, method, amount_cents, reference, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      insertPayment.run('old-cash', TENANT, 'old-sale', 'cash', 5600, null, AT);
      insertPayment.run('old-card', TENANT, 'old-sale', 'card_manual', 6000, 'A48291', AT);
    });
  } finally {
    store.close();
  }
}

describe('the migration that gives card payments a local folio (E1-83)', () => {
  it('keeps the payments of a register that had them, without a folio, and the first new card payment starts at 1', () => {
    seedBeforeCardFolios();
    const store = LocalStore.open({ path: databasePath, appVersion: '0.2.39' });
    try {
      expect(store.prepare('SELECT id, method, amount_cents, reference, local_folio FROM payment ORDER BY id').all()).toEqual([
        { id: 'old-card', method: 'card_manual', amount_cents: 6000, reference: 'A48291', local_folio: null },
        { id: 'old-cash', method: 'cash', amount_cents: 5600, reference: null, local_folio: null },
      ]);
      const book = new CardFolioBook(store, TENANT, { businessName: () => 'Tlapalería', registerCode: () => 'C1' });
      expect(book.peek()).toBe('TLAPC10000001');
    } finally {
      store.close();
    }
  });

  it('refuses a folio on a payment that is not by card, a folio out of format and the same folio twice', () => {
    seedBeforeCardFolios();
    const store = LocalStore.open({ path: databasePath, appVersion: '0.2.39' });
    try {
      const insert = store.prepare(
        "INSERT INTO payment (id, tenant_id, sale_id, method, amount_cents, reference, recorded_at, local_folio) VALUES (?, ?, 'old-sale', ?, 100, 'B1', ?, ?)",
      );
      expect(() => insert.run('cash-with-folio', TENANT, 'cash', AT, 'TLAPC10000001')).toThrow(/CHECK/u);
      expect(() => insert.run('short-folio', TENANT, 'card_manual', AT, 'TLAP-1')).toThrow(/CHECK/u);
      expect(() => insert.run('letter-in-counter', TENANT, 'card_manual', AT, 'TLAPC1000000A')).toThrow(/CHECK/u);
      insert.run('first-card', TENANT, 'card_manual', AT, 'TLAPC10000001');
      expect(() => insert.run('same-folio', TENANT, 'card_manual', AT, 'TLAPC10000001')).toThrow(/UNIQUE/u);
    } finally {
      store.close();
    }
  });
});
