import { test as base, expect, type ElectronApplication } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
import {
  createTemporaryUserData,
  forceClose,
  launchRegister,
  quitRegister,
  readMainPid,
  recordStartupOptions,
  removeTemporaryUserData,
  signInWindow,
  testSalePaths,
} from './register-harness.ts';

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

/** Deterministic UUIDv7-shaped ids, as the bridge checks them. */
const id = (number: number): string => `01930000-0000-7000-8000-${number.toString(16).padStart(12, '0')}`;
const PLIERS = id(1);
const THINNER = id(2);
const HAMMER = id(3);
const HAMMER_CODE = '7509990000035';

/** Reads the local database from outside the screen. */
async function readRows<Row>(register: ElectronApplication, databasePath: string, sql: string): Promise<Row[]> {
  return register.evaluate(
    (_electron, { path, query }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database.prepare(query).all();
      } finally {
        database.close();
      }
    },
    { path: databasePath, query: sql },
  ) as Promise<Row[]>;
}

/**
 * Writes a store as it was before the links existed: two suppliers with their lists imported, and three products added
 * afterwards with codes those lists have, none of them linked.
 */
async function writeStoreBeforeLinks(register: ElectronApplication, databasePath: string): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, ids }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      const now = '2026-12-01T15:00:00.000Z';
      try {
        database.exec('BEGIN IMMEDIATE');
        const supplier = database.prepare('INSERT INTO supplier (id, tenant_id, name, is_active, revision, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)');
        supplier.run(ids.centro, tenant, 'Ferretera del Centro', now, now);
        supplier.run(ids.north, tenant, 'Eléctrica del Norte', now, now);
        const item = database.prepare(`
          INSERT INTO supplier_catalog_item (id, tenant_id, supplier_id, supplier_code, description, purchase_unit, pieces_per_unit_milli, list_cost_e6, product_id, link_origin, list_date, source, costs_include_vat, barcode)
          VALUES (?, ?, ?, ?, ?, NULL, 1000, ?, NULL, NULL, '2026-12-01', 'file', 0, ?)
        `);
        item.run(ids.pliersItem, tenant, ids.centro, 'PZ-200', 'PINZA ELECTRICISTA 8 PULG', 200_000_000, '7509990000011');
        item.run(ids.thinnerCentro, tenant, ids.centro, 'TH-01', 'THINNER ESTANDAR LITRO', 19_500_000, '7509990000028');
        item.run(ids.thinnerNorth, tenant, ids.north, '7509990000028', 'THINNER STD 1 L', 20_000_000, null);
        item.run(ids.hammerItem, tenant, ids.centro, 'MR-16', 'MARTILLO UÑA 16 OZ', 70_000_000, null);
        const product = database.prepare(`
          INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, unit_cost_e6) VALUES (?, ?, ?, 'piece', ?, 'rate', 1600, ?)
        `);
        const code = database.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)');
        product.run(ids.pliers, tenant, 'Pinza Truper', 3_490_000, 180_000_000);
        code.run(tenant, '7509990000011', ids.pliers);
        product.run(ids.thinner, tenant, 'Thinner estándar', 385_000, 21_000_000);
        code.run(tenant, '7509990000028', ids.thinner);
        product.run(ids.hammer, tenant, 'Martillo de uña', 1_160_000, 60_000_000);
        code.run(tenant, ids.hammerCode, ids.hammer);
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    {
      path: databasePath,
      tenant: LOCAL_TENANT_ID,
      ids: {
        centro: id(10),
        north: id(11),
        pliersItem: id(20),
        thinnerCentro: id(21),
        thinnerNorth: id(22),
        hammerItem: id(23),
        pliers: PLIERS,
        thinner: THINNER,
        hammer: HAMMER,
        hammerCode: HAMMER_CODE,
      },
    },
  );
}

test('offers once to link the products a store had before the links, and links a code added in F10 (E1-79)', async ({ userDataDir, launch }) => {
  // The register starts three times: to write the old store, after the upgrade, and to check the notice is not offered again.
  test.setTimeout(120_000);
  const { databasePath } = testSalePaths(userDataDir);
  const first = await launch();
  await signInWindow(first);
  await writeStoreBeforeLinks(first, databasePath);
  await quitRegister(first);

  // The upgraded register offers the review once, after the owner signs in.
  const register = await launch();
  const page = await signInWindow(register);
  const notice = page.getByRole('status', { name: 'Productos sin vincular' });
  await expect(notice).toContainText('2 productos de tu catálogo tienen el código de una lista de proveedor');
  await notice.getByRole('button', { name: 'Revisar' }).click();

  const review = page.locator('dialog[aria-labelledby="link-review-title"]');
  await expect(review.getByRole('heading', { name: 'Vincular productos con las listas' })).toBeVisible();
  await expect(review.getByLabel('Resumen de la revisión')).toHaveText('1 listo para vincular · 1 con varias listas: elige una');
  const pliersRow = review.getByRole('row', { name: 'Pinza Truper' });
  await expect(pliersRow).toContainText('$208.80');
  await expect(pliersRow).toContainText('$232.00');
  await expect(pliersRow).toContainText('+$23.20 (+11.1 %)');
  await expect(review.getByRole('row', { name: 'Thinner estándar' })).toContainText('Elige una lista');

  await page.keyboard.press('F2');
  const confirm = page.getByRole('dialog', { name: '¿Vincular 1 producto?' });
  await expect(confirm).toContainText('A 1 se le pone el costo de la lista');
  await confirm.getByRole('button', { name: /Sí, vincular/ }).click();
  await expect(review).toContainText('Listo: 1 producto vinculado, cambió el costo de 1.');

  await review.getByRole('row', { name: 'Thinner estándar' }).getByRole('button', { name: 'No vincular' }).click();
  await expect(review).toContainText('No hay productos por vincular');
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await expect(notice).toHaveCount(0);

  expect(await readRows(register, databasePath, `SELECT unit_cost_e6 FROM product WHERE id = '${PLIERS}'`)).toEqual([{ unit_cost_e6: 200_000_000 }]);
  expect(await readRows(register, databasePath, "SELECT product_id, link_origin FROM supplier_catalog_item WHERE supplier_code = 'PZ-200'")).toEqual([
    { product_id: PLIERS, link_origin: 'supplier_code' },
  ]);
  expect(await readRows(register, databasePath, 'SELECT product_id, supplier_code FROM supplier_catalog_link_dismissal ORDER BY supplier_code')).toEqual([
    { product_id: THINNER, supplier_code: '7509990000028' },
    { product_id: THINNER, supplier_code: 'TH-01' },
  ]);
  expect(await readRows(register, databasePath, `SELECT unit_cost_e6 FROM product WHERE id = '${THINNER}'`)).toEqual([{ unit_cost_e6: 21_000_000 }]);

  // In the panel, the code of the supplier added to the hammer is in a list: «Sí» fills its cost and F2 saves the link.
  const lookup = page.getByRole('combobox', { name: 'Buscar producto' });
  await lookup.click();
  await page.keyboard.type(HAMMER_CODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status', { name: 'Total', exact: true })).toHaveText('$116.00');
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Martillo de uña' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Código de barras' }).fill('MR-16');
  await page.keyboard.press('Enter');
  const question = page.getByRole('dialog', { name: '¿Vincular con el catálogo?' });
  await expect(question).toContainText('Este código pertenece a «MARTILLO UÑA 16 OZ» del catálogo de Ferretera del Centro (lista del 01/12/2026), costo $81.20 con IVA. ¿Vincularlo?');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Vinculado con «MARTILLO UÑA 16 OZ» de Ferretera del Centro/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Costo con IVA (opcional)' })).toHaveValue('81.20');
  await page.keyboard.press('F2');
  await expect(page.getByText(/Quedó vinculado con «MARTILLO UÑA 16 OZ»/)).toBeVisible();

  expect(await readRows(register, databasePath, `SELECT unit_cost_e6 FROM product WHERE id = '${HAMMER}'`)).toEqual([{ unit_cost_e6: 70_000_000 }]);
  expect(await readRows(register, databasePath, "SELECT product_id FROM supplier_catalog_item WHERE supplier_code = 'MR-16'")).toEqual([{ product_id: HAMMER }]);
  await page.keyboard.press('Escape');

  // The notice was offered once: it does not come back at the next sign-in.
  await quitRegister(register);
  const again = await launch();
  const pageAgain = await signInWindow(again);
  await expect(pageAgain.getByRole('combobox', { name: 'Buscar producto' })).toBeVisible();
  await expect(pageAgain.getByRole('status', { name: 'Productos sin vincular' })).toHaveCount(0);
});
