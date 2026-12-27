import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
import {
  createTemporaryUserData,
  forceClose,
  launchRegister,
  readMainPid,
  recordStartupOptions,
  removeTemporaryUserData,
  signInWindow,
  testSalePaths,
} from './register-harness.ts';

/** A restaurant with a pharmacy corner: tacos for the kitchen, and an antibiotic that keeps its prescription (ADR 0158). */
const TACO = { id: '0194f000-0000-7000-8000-00000000d001', code: '4000000000501', name: 'Taco al pastor', priceE4: 250_000, prescription: 'none' };
const AMOXICILLIN = { id: '0194f000-0000-7000-8000-00000000d003', code: '4000000000525', name: 'Amoxicilina 500 mg', priceE4: 1_200_000, prescription: 'retained' };
const TABLE_1 = '0194f000-0000-7000-8000-00000000a001';
const KITCHEN = '0194f000-0000-7000-8000-00000000b001';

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

/** Writes the products and the setup of the modules as the core would leave them in the register. */
async function seed(register: ElectronApplication, databasePath: string): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, products, ids }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      try {
        database.exec('BEGIN IMMEDIATE');
        for (const product of products) {
          database
            .prepare(`INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, prescription) VALUES (?, ?, ?, 'piece', ?, 'rate', 1600, ?)`)
            .run(product.id, tenant, product.name, product.priceE4, product.prescription);
          database.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)').run(tenant, product.code, product.id);
        }
        database.prepare("INSERT INTO business_setup (tenant_id, dining, pharmacy, read_at) VALUES (?, 1, 1, '2027-01-11T09:00:00Z')").run(tenant);
        database.prepare("INSERT INTO dining_table (id, tenant_id, name, area, seats, grid_x, grid_y) VALUES (?, ?, '1', 'Terraza', 4, 0, 0)").run(ids.table, tenant);
        database.prepare("INSERT INTO kitchen_station (id, tenant_id, name, position) VALUES (?, ?, 'Cocina', 1)").run(ids.kitchen, tenant);
        database.prepare('INSERT INTO kitchen_station_product (tenant_id, product_id, station_id) VALUES (?, ?, ?)').run(tenant, ids.taco, ids.kitchen);
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    { path: databasePath, tenant: LOCAL_TENANT_ID, products: [TACO, AMOXICILLIN], ids: { table: TABLE_1, kitchen: KITCHEN, taco: TACO.id } },
  );
}

function lookupBox(page: Page): Locator {
  return page.getByRole('combobox', { name: 'Buscar producto' });
}

function payment(page: Page): Locator {
  return page.getByRole('dialog', { name: /^(Cobrar|Venta registrada|Venta cobrada)$/ });
}

async function payExactCash(page: Page, folio: string): Promise<void> {
  await expect(payment(page)).toBeVisible();
  await expect(page.getByRole('status', { name: 'Estado del cobro' })).toHaveText('Pago exacto');
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText(`Folio ${folio}`);
  await page.keyboard.press('n');
  await expect(payment(page)).toHaveCount(0);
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

test('opens a table, sends its tacos to the kitchen, charges the check in a normal sale and frees the table (F4-19)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const databasePath = testSalePaths(userDataDir).databasePath;
  await seed(register, databasePath);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();

  await page.keyboard.press('Control+F3');
  const tables = page.getByRole('dialog', { name: 'Mesas' });
  await tables.getByRole('gridcell', { name: 'Mesa 1, libre' }).click();
  await tables.getByLabel('Personas').fill('2');
  await tables.getByRole('button', { name: 'Abrir cuenta' }).click();
  await tables.getByLabel('Agregar producto').fill('taco');
  await tables.getByLabel('Agregar producto').press('Enter');
  await tables.getByRole('button', { name: 'Taco al pastor' }).click();
  await tables.getByLabel('Nota para cocina').fill('sin cebolla');
  await tables.getByRole('button', { name: 'Taco al pastor' }).click();
  await expect(tables.getByRole('list', { name: 'Platillos de la cuenta' }).getByRole('listitem')).toHaveCount(2);

  await tables.getByRole('button', { name: 'Mandar a cocina' }).click();
  await expect(tables.getByRole('status')).toHaveText('Enviado a Cocina (comanda 1).');
  await expect(tables.getByRole('list', { name: 'Platillos de la cuenta' })).toContainText('Comanda 1');

  await tables.getByRole('button', { name: 'Cobrar todo' }).click();
  await expect(tables).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Total', exact: true })).toHaveText('$50.00');
  await page.keyboard.press('F12');
  await payExactCash(page, 'T1-000001');

  // The sale charged the check, and the register shows the table free again.
  await expect(tables.getByRole('gridcell', { name: 'Mesa 1, libre' })).toBeVisible();
  expect(await query(register, databasePath, `SELECT status FROM table_order`)).toEqual([{ status: 'closed' }]);
  expect(await query(register, databasePath, `SELECT count(*) AS charged FROM table_order_line WHERE charged_sale_id IS NOT NULL`)).toEqual([{ charged: 2 }]);
});

test('asks once for the prescription of an antibiotic, keeps it with the line, and works offline (F4-21)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const databasePath = testSalePaths(userDataDir).databasePath;
  await seed(register, databasePath);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();

  await page.keyboard.type(AMOXICILLIN.code);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('row', { name: /Amoxicilina/u })).toBeVisible();
  await page.keyboard.press('F12');
  const controls = page.getByRole('dialog', { name: 'Antes de cobrar' });
  await expect(controls.getByRole('group', { name: 'Receta médica' })).toBeVisible();
  await expect(controls.getByRole('checkbox', { name: 'Se retiene la receta' })).toBeChecked();
  await expect(controls.getByRole('button', { name: /Cobrar/u })).toBeDisabled();
  await controls.getByLabel('Nombre del médico').fill('Dra. Ana López');
  await controls.getByLabel('Cédula profesional').fill('12a34567');
  await controls.getByLabel('Folio de la receta').fill('R-88');
  await controls.getByRole('button', { name: /Cobrar/u }).click();
  await payExactCash(page, 'T1-000001');

  expect(await query(register, databasePath, `SELECT doctor_name, doctor_license, folio, retained FROM sale_line_prescription`)).toEqual([
    { doctor_name: 'Dra. Ana López', doctor_license: '1234567', folio: 'R-88', retained: 1 },
  ]);
});
