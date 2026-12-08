import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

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

const PLIERS_BARCODE = '7501112223334';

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

/** Reads the local database from outside the screen, the way the owner's accountant would see it. */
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

/** Adds a supplier and imports its list, whose costs already include VAT, from the screens of E1-51. */
async function importList(register: ElectronApplication, page: Page, csvPath: string): Promise<void> {
  const dialog = page.locator('dialog[aria-labelledby="order-title"]');
  // The window to choose a file is the one of Windows, which a test cannot click: it answers with the list.
  await register.evaluate(({ dialog: electronDialog }, path) => {
    electronDialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [path] })) as typeof electronDialog.showOpenDialog;
  }, csvPath);
  await page.keyboard.press('Shift+F11');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await page.getByRole('button', { name: /Proveedores/ }).click();
  await page.getByRole('textbox', { name: 'Nombre del proveedor' }).fill('Ferretera del Centro');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('Listo. El proveedor quedó guardado');
  await page.getByRole('button', { name: /Lista de precios/ }).click();
  await page.getByRole('button', { name: /Importar lista/ }).click();
  await page.getByRole('combobox', { name: '¿Los costos del archivo incluyen IVA?' }).selectOption('yes');
  await page.getByRole('textbox', { name: 'Fecha de la lista (AAAA-MM-DD)' }).fill('2026-12-01');
  await page.getByRole('button', { name: /Reemplazar la lista/ }).click();
  await expect(dialog).toContainText('Entraron 2 artículos');
  while ((await page.getByRole('dialog').count()) > 0) {
    await page.keyboard.press('Escape');
  }
}

test('offers to link a new product to the item of a list with its code: «Sí» links it with its cost, «No» changes nothing (E1-66)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const csvPath = join(userDataDir, 'lista.csv');
  writeFileSync(csvPath, `codigo,descripcion,costo,piezas,codigo de barras\nPZ-200,PINZA ELECTRICISTA 8 PULG,232.00,1,${PLIERS_BARCODE}\nCJ-10,CLAVO 2 PULG CAJA,116.00,10,\n`);
  await importList(register, page, csvPath);

  // The pliers are scanned at the sale: the catalog does not have them, but the list of the supplier does.
  await page.keyboard.type(PLIERS_BARCODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText(`No encontramos «${PLIERS_BARCODE}»`);
  await page.keyboard.press('F5');
  await expect(page.getByRole('heading', { name: 'Producto nuevo' })).toBeVisible();
  await expect(page.getByRole('dialog').last()).toContainText(
    'Este código pertenece a «PINZA ELECTRICISTA 8 PULG» del catálogo de Ferretera del Centro (lista del 01/12/2026), costo $232.00 con IVA. ¿Vincularlo?',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Vinculado con «PINZA ELECTRICISTA 8 PULG» de Ferretera del Centro \(código PZ-200/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Nombre' })).toHaveValue('PINZA ELECTRICISTA 8 PULG');
  await expect(page.getByRole('textbox', { name: 'Costo con IVA (opcional)' })).toHaveValue('232.00');
  await expect(page.getByLabel('Costo sin IVA')).toHaveText('$200.00');
  await page.getByRole('textbox', { name: 'Precio (IVA incluido)' }).fill('349');
  await page.keyboard.press('F2');
  await expect(page.getByRole('status').filter({ hasText: 'Producto nuevo: PINZA ELECTRICISTA 8 PULG' })).toBeVisible();

  const [pliers] = await readRows<{ id: string; unit_cost_e6: number }>(register, databasePath, "SELECT id, unit_cost_e6 FROM product WHERE name = 'PINZA ELECTRICISTA 8 PULG'");
  expect(pliers?.unit_cost_e6).toBe(200_000_000);
  expect(await readRows(register, databasePath, `SELECT supplier_code, list_cost_e6 FROM supplier_product_code WHERE product_id = '${pliers?.id ?? ''}'`)).toEqual([
    { supplier_code: 'PZ-200', list_cost_e6: 200_000_000 },
  ]);
  expect(await readRows(register, databasePath, "SELECT product_id, link_origin FROM supplier_catalog_item WHERE supplier_code = 'PZ-200'")).toEqual([
    { product_id: pliers?.id, link_origin: 'supplier_code' },
  ]);
  expect(await readRows(register, databasePath, "SELECT detail FROM audit_log WHERE action = 'supplier_catalog.link'")).toEqual([
    { detail: expect.stringContaining('PZ-200 (PINZA ELECTRICISTA 8 PULG) of the list of 2026-12-01 tied to the new product') },
  ]);

  // The owner adds the box of nails by hand, types its code, and says «No»: nothing of the list is used.
  await page.keyboard.press('Delete');
  // The sale screen ignores keys while it is still busy with the product just added; F5 is pressed until the form opens.
  await expect(async () => {
    await page.keyboard.press('F5');
    await expect(page.getByRole('heading', { name: 'Producto nuevo' })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole('textbox', { name: 'Código de barras' }).fill('CJ-10');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').last()).toContainText('Este código pertenece a «CLAVO 2 PULG CAJA»');
  await expect(page.getByRole('dialog').last()).toContainText('costo $11.60 con IVA (presentación de 10)');
  await page.keyboard.press('Escape');
  await expect(page.getByText(/Este código pertenece/)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Producto nuevo' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Costo con IVA (opcional)' })).toHaveValue('');
  await expect(page.getByText(/Vinculado con/)).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Nombre' }).fill('Clavo 2 pulgadas');
  await page.getByRole('textbox', { name: 'Precio (IVA incluido)' }).fill('2');
  await page.keyboard.press('F2');
  await expect(page.getByRole('status').filter({ hasText: 'Producto nuevo: Clavo 2 pulgadas' })).toBeVisible();
  expect(await readRows(register, databasePath, "SELECT product_id FROM supplier_catalog_item WHERE supplier_code = 'CJ-10'")).toEqual([{ product_id: null }]);
  expect(await readRows(register, databasePath, "SELECT count(*) AS total FROM audit_log WHERE action = 'supplier_catalog.link'")).toEqual([{ total: 1 }]);
});
