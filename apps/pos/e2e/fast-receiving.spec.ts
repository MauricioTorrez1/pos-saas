import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import {
  chooseFromMenu,
  createTemporaryUserData,
  forceClose,
  launchRegister,
  readMainPid,
  recordStartupOptions,
  removeTemporaryUserData,
  signInWindow,
  testSalePaths,
} from './register-harness.ts';

const HAMMER_CODE = '2000000000107';
const HAMMER_NAME = 'Martillo uña curva 16 oz';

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

/** Adds a supplier and the code it gives to the hammer, from the orders to suppliers. */
async function addSupplierWithCode(page: Page): Promise<void> {
  const dialog = page.locator('dialog[aria-labelledby="order-title"]');
  await page.keyboard.press('Shift+F11');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await page.keyboard.press('F3');
  await expect(page.getByRole('heading', { name: 'Proveedores' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Nombre del proveedor' }).fill('Ferretera del Centro');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('Listo. El proveedor quedó guardado');
  await page.keyboard.press('F4');
  await expect(page.getByRole('heading', { name: 'Códigos de Ferretera del Centro' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Producto', exact: true }).fill(HAMMER_CODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: HAMMER_NAME })).toBeVisible();
  await page.getByRole('button', { name: 'Agregar un código' }).click();
  await page.getByRole('textbox', { name: 'Código o SKU del proveedor 1' }).fill('MAR-16');
  await page.getByRole('textbox', { name: 'Costo de lista 1 (opcional)' }).fill('55');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('Listo. Los códigos quedaron guardados');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Producto', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Ferretera del Centro/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  // The order list is read again on the way back, and Esc closes it meanwhile.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

/** Scans a code into the panel the way the scanner does: the code and Enter. */
async function scan(page: Page, code: string): Promise<void> {
  const box = page.getByRole('textbox', { name: 'Código para recibir' });
  await box.fill(code);
  await box.press('Enter');
  await expect(box).toHaveValue('');
}

test('receiving without an order by scanning, comparing with the invoice, resuming the draft and linking an unknown code (E1-77)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  await addSupplierWithCode(page);

  // The panel lives in the Inventario menu.
  await chooseFromMenu(page, 'Inventario', 'Recibir mercancía');
  await expect(page.getByRole('heading', { name: 'Recibir mercancía' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Proveedor' }).selectOption({ label: 'Ferretera del Centro' });
  await page.getByRole('button', { name: 'Sin pedido' }).click();
  await expect(page.getByRole('heading', { name: 'Recibir sin pedido · Ferretera del Centro' })).toBeVisible();

  // One per scan, 3*code adds three by the code of the supplier, and + adds one more to the line just scanned.
  const quantity = page.getByRole('textbox', { name: `Llega de ${HAMMER_NAME}` });
  await scan(page, HAMMER_CODE);
  await expect(quantity).toHaveValue('1');
  await expect(page.getByRole('textbox', { name: `Costo sin IVA de ${HAMMER_NAME}` })).toHaveValue('55.00');
  await scan(page, '3*MAR-16');
  await expect(quantity).toHaveValue('4');
  await page.getByRole('textbox', { name: 'Código para recibir' }).press('+');
  await expect(quantity).toHaveValue('5');

  // The cost with VAT of the invoice gives the one without VAT.
  await page.getByRole('textbox', { name: `Costo con IVA de ${HAMMER_NAME}` }).fill('69.60');
  await expect(page.getByRole('textbox', { name: `Costo sin IVA de ${HAMMER_NAME}` })).toHaveValue('60.00');
  await page.getByRole('textbox', { name: 'Folio de la factura (opcional)' }).fill('A-77');
  await expect(page.getByText('Guardado', { exact: true })).toBeVisible();

  // Esc saves and leaves; the receipt in progress is resumed later with everything in it.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Recibir mercancía' })).toBeVisible();
  await page.getByRole('button', { name: /Retomar Ferretera del Centro · sin pedido · 1 productos/ }).click();
  await expect(quantity).toHaveValue('5');
  await expect(page.getByRole('textbox', { name: `Costo sin IVA de ${HAMMER_NAME}` })).toHaveValue('60.00');

  // A code nobody knows is linked to the product the owner finds, and the next scan of it adds one.
  await scan(page, 'ZZZ-1');
  await expect(page.getByRole('region', { name: 'Código desconocido' })).toContainText('No encontramos «ZZZ-1»');
  await page.getByRole('textbox', { name: 'Buscar el producto para ligar el código' }).fill('martillo');
  await page.getByRole('textbox', { name: 'Buscar el producto para ligar el código' }).press('Enter');
  await page.getByRole('button', { name: `Ligar a ${HAMMER_NAME}` }).click();
  await expect(quantity).toHaveValue('6');

  // The invoice says $417.60 with VAT: six hammers at $69.60.
  await page.getByRole('textbox', { name: 'Total de la factura c/IVA' }).fill('417.60');
  await expect(page.getByRole('status', { name: 'Comparación del total' })).toHaveText('Coincide con la factura.');
  await page.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' }).fill('350');
  await expect(page.getByRole('status', { name: 'Comparación del subtotal' })).toHaveText('Lo recibido suma $10.00 más que la factura.');
  await page.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' }).fill('360');

  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Recepción terminada' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Recepción terminada' }).getByRole('status')).toContainText('REC-0001 entró al inventario por $360.00 antes de IVA, contra PED-0001 (pedido creado al recibir).');
  await page.keyboard.press('Escape');

  expect(await readRows(register, databasePath, "SELECT quantity_milli, unit_cost_e6 FROM stock_movement WHERE type = 'purchase'")).toEqual([{ quantity_milli: 6_000, unit_cost_e6: 60_000_000 }]);
  expect(await readRows(register, databasePath, 'SELECT status, notes FROM purchase_order')).toEqual([{ status: 'sent', notes: 'Recibido sin pedido' }]);
  expect(await readRows(register, databasePath, 'SELECT document_folio, document_subtotal_cents, total_cents FROM purchase_receipt')).toEqual([
    { document_folio: 'A-77', document_subtotal_cents: 36_000, total_cents: 36_000 },
  ]);
  expect(await readRows(register, databasePath, 'SELECT amount_cents FROM supplier_payable')).toEqual([{ amount_cents: 41_760 }]);
  expect(await readRows(register, databasePath, "SELECT supplier_code FROM supplier_product_code ORDER BY supplier_code")).toEqual([{ supplier_code: 'MAR-16' }, { supplier_code: 'ZZZ-1' }]);
  expect(await readRows(register, databasePath, 'SELECT count(*) AS drafts FROM receiving_draft')).toEqual([{ drafts: 0 }]);
});

test('an order typed with the cost with VAT shows the right costs, the stock and the price, and the invoice amounts fill each other (E1-81)', async ({ userDataDir, launch }) => {
  // The cost in F10, a supplier, an order sent and the panel: more steps than the default half minute allows on a slow runner.
  test.setTimeout(90_000);
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const missingCosts = page.locator('dialog[aria-labelledby="missing-costs-title"]');
  const orderDialog = page.locator('dialog[aria-labelledby="order-title"]');

  await addSupplierWithCode(page);

  // F10 keeps the hammer at $50.00 without VAT, which it shows as $58.00 with VAT.
  await page.keyboard.press('Shift+F1');
  await missingCosts.getByRole('button', { name: `Colocar costo a ${HAMMER_NAME}` }).click();
  await expect(missingCosts.getByRole('textbox', { name: 'Costo c/IVA' })).toBeFocused();
  await page.keyboard.type('58');
  await page.keyboard.press('Enter');
  await expect(missingCosts.getByRole('note')).toHaveText(`Guardé el costo de «${HAMMER_NAME}»: $50.00 sin IVA.`);
  // The keys wait while the next product without a cost is looked for; the hammer leaves the screen once it is found.
  await expect(missingCosts.getByRole('heading', { name: HAMMER_NAME })).toHaveCount(0);
  // Esc ends the round and goes back to the list, and the next Esc closes it while the list is read again.
  await page.keyboard.press('Escape');
  await expect(missingCosts.getByRole('region', { name: 'Colocar costo' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(missingCosts).toHaveCount(0);

  // The owner orders two hammers and types in the order the cost as it is read, with VAT.
  await expect(page.getByRole('combobox', { name: 'Buscar producto' })).toBeFocused();
  await page.keyboard.press('Shift+F11');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Pedido nuevo' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Buscar producto para el pedido' }).fill('mar-16');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: `Cantidad de ${HAMMER_NAME}` }).fill('2');
  await page.getByRole('textbox', { name: `Costo estimado de ${HAMMER_NAME}` }).fill('58');
  await expect(page.getByRole('columnheader', { name: 'Costo estimado s/IVA' })).toBeVisible();
  await page.keyboard.press('F2');
  await expect(orderDialog).toContainText('Borrador guardado: PED-0001');
  await page.keyboard.press('F4');
  await expect(orderDialog).toContainText('¿Marcar como enviado?');
  await page.keyboard.press('F4');
  await expect(orderDialog).toContainText('PED-0001 quedó como enviado');
  // Esc goes back to the list of orders, and the next one closes it while the list is read again.
  await page.keyboard.press('Escape');
  await expect(orderDialog.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(orderDialog).toHaveCount(0);

  // Receiving the order shows the cost of F10 in each box, not the cost with VAT as if it had none.
  await chooseFromMenu(page, 'Inventario', 'Recibir mercancía');
  await page.getByRole('combobox', { name: 'Proveedor' }).selectOption({ label: 'Ferretera del Centro' });
  await page.getByRole('button', { name: /PED-0001/ }).click();
  await expect(page.getByRole('heading', { name: 'Recibir PED-0001 · Ferretera del Centro' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: `Costo sin IVA de ${HAMMER_NAME}` })).toHaveValue('50.00');
  await expect(page.getByRole('textbox', { name: `Costo con IVA de ${HAMMER_NAME}` })).toHaveValue('58.00');
  await expect(page.getByRole('row', { name: HAMMER_NAME })).toContainText('Pedido a $50.00');

  // Each line shows the stock and the sale price, and the owner changes the price there as F10 does.
  await page.keyboard.press('F4');
  await expect(page.getByLabel(`Existencia de ${HAMMER_NAME}`)).toContainText('Quedará en');
  const price = page.getByRole('textbox', { name: `Precio de venta de ${HAMMER_NAME}` });
  await expect(price).toHaveValue('116.00');
  await price.fill('120');
  await price.press('Enter');
  await expect(page.getByText(`Precio de ${HAMMER_NAME}: $116.00 → $120.00.`)).toBeVisible();
  expect(await readRows(register, databasePath, `SELECT unit_price_e4 AS price FROM product WHERE name = '${HAMMER_NAME}'`)).toEqual([{ price: 1_200_000 }]);
  expect(await readRows(register, databasePath, 'SELECT count(*) AS changes FROM product_price_change')).toEqual([{ changes: 1 }]);

  // The total of the invoice with VAT writes the subtotal without it, and the other way round.
  await page.getByRole('textbox', { name: 'Total de la factura c/IVA' }).fill('116');
  await expect(page.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' })).toHaveValue('100.00');
  await expect(page.getByRole('status', { name: 'Comparación del subtotal' })).toHaveText('Coincide con la factura.');
  await page.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' }).fill('50');
  await expect(page.getByRole('textbox', { name: 'Total de la factura c/IVA' })).toHaveValue('58.00');
});

test('a product without cost that will not be sold any more is given up from the review, audited and queued (ADR 0159)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const missingCosts = page.locator('dialog[aria-labelledby="missing-costs-title"]');

  await page.keyboard.press('Shift+F1');
  await missingCosts.getByRole('button', { name: `Eliminar ${HAMMER_NAME}` }).click();
  const question = page.getByRole('dialog', { name: `¿Eliminar ${HAMMER_NAME}?` });
  await expect(question).toContainText('«Dados de baja»');
  await page.keyboard.press('Enter');

  await expect(question).toHaveCount(0);
  await expect(missingCosts.getByRole('note')).toContainText(`Eliminaste «${HAMMER_NAME}»`);
  await expect(missingCosts.getByRole('rowheader', { name: HAMMER_NAME })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(missingCosts).toHaveCount(0);

  expect(await readRows(register, databasePath, `SELECT is_active FROM product WHERE name = '${HAMMER_NAME}'`)).toEqual([{ is_active: 0 }]);
  expect(await readRows(register, databasePath, `SELECT count(*) AS codes FROM product_barcode WHERE code = '${HAMMER_CODE}'`)).toEqual([{ codes: 0 }]);
  expect(await readRows(register, databasePath, "SELECT count(*) AS entries FROM audit_log WHERE action = 'product.update'")).toEqual([{ entries: 1 }]);
  expect(await readRows(register, databasePath, "SELECT count(*) AS queued FROM sync_outbox WHERE type = 'product.updated'")).toEqual([{ queued: 1 }]);
});
