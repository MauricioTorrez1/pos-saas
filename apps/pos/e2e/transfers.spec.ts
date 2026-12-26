import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

/** The branches and the products this test writes (F4-05, F4-06, ADR 0151). */
const MAIN = { id: '0194f000-0000-7000-8000-000000000b01', code: 'MATRIZ', name: 'Sucursal principal' };
const NORTH = { id: '0194f000-0000-7000-8000-000000000b02', code: 'NORTE', name: 'Sucursal norte' };
const CEMENT = { id: '0194f000-0000-7000-8000-000000000b11', name: 'Cemento gris 50 kg' };
const INCOMING = { id: '0194f000-0000-7000-8000-000000000b21', lineId: '0194f000-0000-7000-8000-000000000b22' };
const OWNER_ID = '0194f000-0000-7000-8000-000000000b31';

const test = base.extend<{
  userDataDir: string;
  launch: () => Promise<ElectronApplication>;
}>({
  // Playwright requires an object pattern as the first argument, even when it is empty.
  userDataDir: async ({}, use) => {
    const userDataDir = createTemporaryUserData();
    await use(userDataDir);
    await removeTemporaryUserData(userDataDir);
  },
  // A failed test can leave the app open, and Windows would not let the folder be deleted.
  launch: async ({ userDataDir }, use) => {
    const running = new Set<number>();
    await use(async () => {
      const register = await launchRegister(userDataDir, recordStartupOptions(userDataDir));
      const mainPid = await readMainPid(register);
      running.add(mainPid);
      register.once('close', () => running.delete(mainPid));
      return register;
    });
    await Promise.all([...running].map(forceClose));
  },
});

/** Writes what the branch feed would have brought: the branches, a product with stock and a transfer on its way here. */
async function seed(register: ElectronApplication, databasePath: string): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, main, north, cement, incoming, ownerId }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const { randomUUID } = process.getBuiltinModule('node:crypto');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      const now = new Date().toISOString();
      try {
        database.exec('BEGIN IMMEDIATE');
        database.prepare('INSERT INTO branch (id, tenant_id, code, name, is_own, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(main.id, tenant, main.code, main.name, now);
        database.prepare('INSERT INTO branch (id, tenant_id, code, name, is_own, updated_at) VALUES (?, ?, ?, ?, 0, ?)').run(north.id, tenant, north.code, north.name, now);
        database
          .prepare(`INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp) VALUES (?, ?, ?, 'piece', 2500000, 'rate', 1600)`)
          .run(cement.id, tenant, cement.name);
        database
          .prepare(`INSERT INTO stock_movement (id, tenant_id, product_id, type, quantity_milli, unit_cost_e6, source, source_id, occurred_at) VALUES (?, ?, ?, 'opening_balance', 10000, NULL, 'opening', ?, ?)`)
          .run(randomUUID(), tenant, cement.id, randomUUID(), now);
        database
          .prepare('INSERT INTO stock_transfer (id, tenant_id, source_branch_id, destination_branch_id, sent_by, note, sent_at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
          .run(incoming.id, tenant, north.id, main.id, ownerId, now);
        database
          .prepare('INSERT INTO stock_transfer_line (id, tenant_id, transfer_id, position, product_id, quantity_milli) VALUES (?, ?, ?, 1, ?, 5000)')
          .run(incoming.lineId, tenant, incoming.id, cement.id);
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    { path: databasePath, tenant: LOCAL_TENANT_ID, main: MAIN, north: NORTH, cement: CEMENT, incoming: INCOMING, ownerId: OWNER_ID },
  );
}

async function query(register: ElectronApplication, databasePath: string, sql: string): Promise<unknown[]> {
  return register.evaluate(
    (_electron, { path, statement }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database.prepare(statement).all();
      } finally {
        database.close();
      }
    },
    { path: databasePath, statement: sql },
  );
}

function lookupBox(page: Page): Locator {
  return page.getByRole('combobox', { name: 'Buscar producto' });
}

test('receives a transfer with less than was sent and sends goods to another branch, without internet (F4-06)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const { databasePath } = testSalePaths(userDataDir);
  await seed(register, databasePath);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();

  await expect(page.locator('.register-notices')).toContainText('1 traspaso en camino a esta sucursal.');
  await page.keyboard.press('Control+F2');
  const dialog = page.getByRole('dialog', { name: 'Traspasos' });
  await expect(dialog).toContainText('Sucursal de esta caja: Sucursal principal');

  await dialog.getByRole('button', { name: 'Recibir', exact: true }).click();
  await dialog.getByLabel(/Cemento gris 50 kg \(salió 5 pza\)/u).fill('4');
  await dialog.getByRole('button', { name: 'Recibir mercancía' }).click();
  await expect(dialog).toContainText('Quedó recibido con diferencias');

  await dialog.getByRole('tab', { name: 'Enviar' }).click();
  await dialog.getByLabel('Buscar producto').fill('Cemento');
  await dialog.getByLabel('Buscar producto').press('Enter');
  await dialog.getByRole('button', { name: CEMENT.name }).click();
  await dialog.getByLabel(/Cemento gris 50 kg \(piezas\)/u).fill('3');
  await dialog.getByRole('button', { name: 'Enviar traspaso' }).click();
  await expect(dialog).toContainText('El traspaso salió a Sucursal norte');
  await expect(dialog.getByRole('tab', { name: 'Enviados' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog).toContainText('En camino');

  // 10 to start, 4 that arrived and 3 that left.
  expect(await query(register, databasePath, `SELECT sum(quantity_milli) AS total FROM stock_movement WHERE product_id = '${CEMENT.id}'`)).toEqual([{ total: 11_000 }]);
  expect(await query(register, databasePath, "SELECT type FROM sync_outbox WHERE type LIKE 'stock.transfer_%' ORDER BY device_seq")).toEqual([
    { type: 'stock.transfer_received' },
    { type: 'stock.transfer_sent' },
  ]);

  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.register-notices')).not.toContainText('traspaso en camino');
});
