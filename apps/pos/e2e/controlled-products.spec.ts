import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

/** Products this test adds, with codes no sample product uses (F4-16, F4-17, F4-20, ADR 0148). */
const PAINT = { id: '0194f000-0000-7000-8000-000000000a51', code: '4000000000510', name: 'Pintura vinílica 1 L', priceE4: 1_200_000, tracking: 'lot', ageRestricted: 0 };
const DRILL = { id: '0194f000-0000-7000-8000-000000000a52', code: '4000000000527', name: 'Taladro 1/2 pulgada', priceE4: 9_990_000, tracking: 'serial', ageRestricted: 0 };
const THINNER = { id: '0194f000-0000-7000-8000-000000000a53', code: '4000000000534', name: 'Thinner 1 L', priceE4: 650_000, tracking: 'none', ageRestricted: 1 };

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

/** A day some days from today, as `YYYY-MM-DD`. */
function dayFromToday(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** Writes the products with their controls and an opening stock, as the catalog would leave them. */
async function seed(register: ElectronApplication, databasePath: string): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, products }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const { randomUUID } = process.getBuiltinModule('node:crypto');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      try {
        database.exec('BEGIN IMMEDIATE');
        for (const product of products) {
          database
            .prepare(
              `INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, stock_tracking, age_restricted) VALUES (?, ?, ?, 'piece', ?, 'rate', 1600, ?, ?)`,
            )
            .run(product.id, tenant, product.name, product.priceE4, product.tracking, product.ageRestricted);
          database.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)').run(tenant, product.code, product.id);
          database
            .prepare(`INSERT INTO stock_movement (id, tenant_id, product_id, type, quantity_milli, unit_cost_e6, source, source_id, occurred_at) VALUES (?, ?, ?, 'opening_balance', 10000, NULL, 'opening', ?, ?)`)
            .run(randomUUID(), tenant, product.id, randomUUID(), new Date().toISOString());
        }
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    { path: databasePath, tenant: LOCAL_TENANT_ID, products: [PAINT, DRILL, THINNER] },
  );
}

async function open(launch: () => Promise<ElectronApplication>, userDataDir: string): Promise<{ register: ElectronApplication; page: Page }> {
  const register = await launch();
  await seed(register, testSalePaths(userDataDir).databasePath);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();
  return { register, page };
}

function lookupBox(page: Page): Locator {
  return page.getByRole('combobox', { name: 'Buscar producto' });
}

function payment(page: Page): Locator {
  return page.getByRole('dialog', { name: /^(Cobrar|Venta registrada|Venta cobrada)$/ });
}

/** A scanner is a keyboard that types a whole code at once and ends it with Enter. */
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

/** Pays the open payment screen in cash with F2 and goes back to the sale. */
async function payExactCash(page: Page, folio: string): Promise<void> {
  await expect(payment(page)).toBeVisible();
  await expect(page.getByRole('status', { name: 'Estado del cobro' })).toHaveText('Pago exacto');
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText(`Folio ${folio}`);
  await expect(payment(page)).toContainText('¿Imprimir ticket?');
  await page.keyboard.press('n');
  await expect(payment(page)).toHaveCount(0);
  await expect(lookupBox(page)).toBeFocused();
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

test('sells the lot that expires first without asking, and another one when the cashier chooses it (F4-16)', async ({ userDataDir, launch }) => {
  const { register, page } = await open(launch, userDataDir);
  const later = dayFromToday(200);
  const sooner = dayFromToday(10);
  const registered = await page.evaluate(
    ({ productId, lots }) => window.traceability.registerStock({ productId, lots }),
    { productId: PAINT.id, lots: [{ code: 'TARDE', expiresOn: later, quantityMilli: 4000 }, { code: 'PRONTO', expiresOn: sooner, quantityMilli: 3000 }] },
  );
  expect(registered.status).toBe('saved');

  await scan(page, PAINT.code);
  await expect(page.locator('.line-lot')).toHaveText(`Lote PRONTO · caduca el ${sooner} · cambiar`);
  await page.keyboard.press('F12');
  await payExactCash(page, 'T1-000001');

  await scan(page, PAINT.code);
  await page.locator('.line-lot').click();
  const picker = page.getByRole('dialog', { name: /¿De qué lote sale/u });
  await picker.getByRole('button', { name: /Lote TARDE/u }).click();
  await expect(picker).toBeHidden();
  await expect(page.locator('.line-lot')).toHaveText(`Lote TARDE · caduca el ${later} · cambiar`);
  await page.keyboard.press('F12');
  await payExactCash(page, 'T1-000002');

  const databasePath = testSalePaths(userDataDir).databasePath;
  expect(
    await query(register, databasePath, `SELECT l.code, m.quantity_milli FROM stock_lot_movement m JOIN stock_lot l ON l.id = m.lot_id WHERE m.kind = 'sale' ORDER BY m.occurred_at, l.code`),
  ).toEqual([
    { code: 'PRONTO', quantity_milli: -1000 },
    { code: 'TARDE', quantity_milli: -1000 },
  ]);
});

test('asks for the serial of a serialized product before charging and refuses one already sold (F4-17)', async ({ userDataDir, launch }) => {
  const { register, page } = await open(launch, userDataDir);
  const registered = await page.evaluate((productId) => window.traceability.registerStock({ productId, serials: ['TP-0001', 'TP-0002'] }), DRILL.id);
  expect(registered.status).toBe('saved');

  await scan(page, DRILL.code);
  await expect(page.getByRole('row', { name: /Taladro/u })).toBeVisible();
  await page.keyboard.press('F12');
  const controls = page.getByRole('dialog', { name: 'Antes de cobrar' });
  await expect(controls).toContainText('0 de 1 serie');
  await page.keyboard.type('tp-0001');
  await page.keyboard.press('Enter');
  await expect(controls).toContainText('1 de 1 serie');
  await page.keyboard.press('Enter');
  await payExactCash(page, 'T1-000001');

  await scan(page, DRILL.code);
  await expect(page.getByRole('row', { name: /Taladro/u })).toBeVisible();
  await page.keyboard.press('F12');
  await page.keyboard.type('TP-0001');
  await page.keyboard.press('Enter');
  await expect(controls.getByRole('alert')).toHaveText('La serie TP-0001 ya se vendió y no ha regresado.');
  await page.getByRole('textbox', { name: 'Número de serie' }).fill('TP-0002');
  await page.keyboard.press('Enter');
  await expect(controls).toContainText('1 de 1 serie');
  await page.keyboard.press('Enter');
  await payExactCash(page, 'T1-000002');

  const databasePath = testSalePaths(userDataDir).databasePath;
  expect(
    await query(register, databasePath, `SELECT s.serial_number, m.kind FROM serial_movement m JOIN product_serial s ON s.id = m.serial_id WHERE m.kind = 'sale' ORDER BY s.serial_number`),
  ).toEqual([
    { serial_number: 'TP-0001', kind: 'sale' },
    { serial_number: 'TP-0002', kind: 'sale' },
  ]);
});

test('asks once to confirm the age of the buyer of a product for adults, offline, and keeps who confirmed it (F4-20)', async ({ userDataDir, launch }) => {
  const { register, page } = await open(launch, userDataDir);

  await scan(page, THINNER.code);
  await scan(page, THINNER.code);
  await expect(page.getByRole('row', { name: /Thinner 1 L 2 pza/u })).toBeVisible();
  await page.keyboard.press('F12');
  const controls = page.getByRole('dialog', { name: 'Antes de cobrar' });
  await expect(controls.getByRole('note')).toContainText('solo para mayores de 18 años');
  await page.keyboard.press('Enter');
  await payExactCash(page, 'T1-000001');

  const databasePath = testSalePaths(userDataDir).databasePath;
  expect(await query(register, databasePath, `SELECT count(*) AS checks FROM sale_age_check c JOIN sale s ON s.id = c.sale_id WHERE s.status = 'completed'`)).toEqual([{ checks: 1 }]);
});
