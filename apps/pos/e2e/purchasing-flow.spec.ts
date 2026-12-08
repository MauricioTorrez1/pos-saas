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

/** Adds a supplier with 30 days of credit and 3 of delivery, and the code it gives to the hammer at $55. */
async function addSupplierWithTerms(page: Page): Promise<void> {
  const dialog = page.locator('dialog[aria-labelledby="order-title"]');
  await page.keyboard.press('F3');
  await expect(page.getByRole('heading', { name: 'Proveedores' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Nombre del proveedor' }).fill('Ferretera del Centro');
  await page.getByRole('textbox', { name: 'Días de crédito' }).fill('30');
  await page.getByRole('textbox', { name: 'Días de entrega (opcional)' }).fill('3');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('Listo. El proveedor quedó guardado');
  await expect(page.getByRole('button', { name: 'Ferretera del Centro · 30 días de crédito' })).toBeVisible();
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
}

test('a product below its minimum becomes a suggested order of its supplier, which is sent, received in part, paid and counted (F2-11 to F2-16)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const dialog = page.locator('dialog[aria-labelledby="order-title"]');

  await page.keyboard.press('Shift+F11');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await addSupplierWithTerms(page);

  // The minimum is set from the line of an order that is never saved: the hammer has no stock, so it is low at once.
  await expect(page.getByRole('button', { name: /Pedido nuevo/ })).toBeEnabled();
  await page.getByRole('button', { name: /Pedido nuevo/ }).click();
  await page.getByRole('textbox', { name: 'Buscar producto para el pedido' }).fill('mar-16');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: `Mínimo de ${HAMMER_NAME}` }).click();
  await page.getByRole('textbox', { name: 'Mínimo', exact: true }).fill('5');
  await page.getByRole('textbox', { name: 'Pedir hasta (opcional)' }).fill('20');
  await page.keyboard.press('Enter');
  await expect(dialog).toContainText(`Listo. Cuando ${HAMMER_NAME} baje de 5`);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();

  // The reorder report groups it with the supplier, with its terms, and creates the draft.
  await page.getByRole('button', { name: /Reorden/ }).click();
  await expect(page.getByRole('heading', { name: 'Reorden' })).toBeVisible();
  const group = page.getByRole('region', { name: 'Ferretera del Centro' });
  await expect(group).toContainText('Ferretera del Centro · 30 días de crédito · entrega en 3 días');
  await expect(group).toContainText(`${HAMMER_NAME} · urgente`);
  await expect(group).toContainText('$1,100.00');
  await page.getByRole('button', { name: /Crear borradores/ }).click();
  await page.getByRole('button', { name: 'PED-0001 · Ferretera del Centro · 1 productos' }).click();

  // The draft has the suggested quantity and the list cost; the owner reviews it and sends it.
  await expect(page.getByRole('heading', { name: 'Pedido PED-0001 · Borrador' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: `Cantidad de ${HAMMER_NAME}` })).toHaveValue('20');
  await expect(page.getByRole('textbox', { name: `Costo estimado de ${HAMMER_NAME}` })).toHaveValue('55.00');
  await page.keyboard.press('F4');
  await expect(dialog).toContainText('¿Marcar como enviado?');
  await page.keyboard.press('F4');
  await expect(dialog).toContainText('PED-0001 quedó como enviado');

  // Half of it arrives, at another cost, with its invoice: the stock goes up and the rest stays pending (F2-13).
  await page.keyboard.press('F7');
  await expect(page.getByRole('heading', { name: 'Recibir PED-0001 · Ferretera del Centro' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: `Llegó de ${HAMMER_NAME}` })).toHaveValue('20');
  await page.getByRole('textbox', { name: `Llegó de ${HAMMER_NAME}` }).fill('12');
  await page.getByRole('textbox', { name: `Costo real de ${HAMMER_NAME}` }).fill('57.75');
  await page.getByRole('textbox', { name: 'Folio de factura o remisión (opcional)' }).fill('FAC-1234');
  await page.getByRole('textbox', { name: 'Subtotal del documento antes de IVA (opcional)' }).fill('693');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('REC-0001 entró al inventario por $693.00 antes de IVA. Lo que falta queda pendiente en el pedido.');
  await expect(page.getByRole('list', { name: 'Diferencias' })).toContainText(`${HAMMER_NAME}: faltaron 8 pza.`);
  await expect(page.getByRole('list', { name: 'Diferencias' })).toContainText('el costo subió de $55.00 a $57.75 (5.00 %)');
  await expect(page.getByRole('textbox', { name: `Llegó de ${HAMMER_NAME}` })).toHaveValue('8');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido PED-0001 · Enviado' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('row', { name: /PED-0001/ })).toContainText('Recibido en parte');

  // The receipt left $803.88 owed with VAT, due in 30 days; part of it is paid by transfer (F2-14).
  await page.keyboard.press('F5');
  await expect(page.getByRole('heading', { name: 'Cuentas por pagar' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Antigüedad de saldos' })).toContainText('$803.88');
  await page.getByRole('button', { name: 'Ferretera del Centro' }).click();
  await expect(page.getByRole('heading', { name: 'Cuenta de Ferretera del Centro' })).toBeVisible();
  await page.getByRole('button', { name: 'Pagar REC-0001' }).click();
  await expect(page.getByRole('textbox', { name: 'Importe' })).toHaveValue('803.88');
  await page.getByRole('textbox', { name: 'Importe' }).fill('500');
  await page.getByRole('textbox', { name: 'Referencia (opcional)' }).fill('SPEI 123');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText('Listo: $500.00 a REC-0001. Quedan $303.88.');
  await expect(page.getByRole('table', { name: 'Estado de cuenta' })).toContainText('Pago por transferencia de REC-0001 · SPEI 123');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();

  // A blind count finds 11 hammers where the ledger has 12; the owner approves the difference (F2-16).
  // The order screen may still be busy after coming back, so the key is pressed again until it opens.
  await expect(async () => {
    await page.keyboard.press('F6');
    await expect(page.getByRole('heading', { name: 'Conteo cíclico' })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole('textbox', { name: 'Buscar' }).fill('martillo');
  await expect(page.getByRole('button', { name: 'Empezar conteo' })).toBeEnabled();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Contar CC-0001' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Productos a contar' })).not.toContainText('12');
  await page.getByRole('textbox', { name: `Contado de ${HAMMER_NAME}` }).fill('11');
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Revisar CC-0001' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Diferencias del conteo' })).toContainText('−1 pza');
  await page.keyboard.press('F2');
  await expect(dialog).toContainText(/CC-0001 quedó aprobado: 1 ajustes por −\$/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();

  expect(await readRows(register, databasePath, 'SELECT payment_terms_days, lead_time_days FROM supplier')).toEqual([{ payment_terms_days: 30, lead_time_days: 3 }]);
  expect(await readRows(register, databasePath, 'SELECT quantity_milli, unit_cost_e6, line_total_cents FROM purchase_order_line')).toEqual([
    { quantity_milli: 20_000, unit_cost_e6: 55_000_000, line_total_cents: 110_000 },
  ]);
  expect(
    await readRows(register, databasePath, "SELECT type FROM sync_outbox WHERE type IN ('supplier.upserted', 'supplier_product.upserted', 'reorder_level.set', 'purchase_order.sent') ORDER BY device_seq"),
  ).toEqual([{ type: 'supplier.upserted' }, { type: 'supplier_product.upserted' }, { type: 'reorder_level.set' }, { type: 'purchase_order.sent' }]);
  expect(await readRows(register, databasePath, "SELECT type, quantity_milli, unit_cost_e6 FROM stock_movement WHERE type = 'purchase'")).toEqual([
    { type: 'purchase', quantity_milli: 12_000, unit_cost_e6: 57_750_000 },
  ]);
  expect(await readRows(register, databasePath, 'SELECT folio, document_folio, document_subtotal_cents, total_cents FROM purchase_receipt')).toEqual([
    { folio: 1, document_folio: 'FAC-1234', document_subtotal_cents: 69_300, total_cents: 69_300 },
  ]);
  expect(await readRows(register, databasePath, "SELECT count(*) AS operations FROM sync_outbox WHERE type = 'purchase_receipt.recorded'")).toEqual([{ operations: 1 }]);
  expect(await readRows(register, databasePath, 'SELECT amount_cents, julianday(due_day) - julianday(received_day) AS days FROM supplier_payable')).toEqual([{ amount_cents: 80_388, days: 30 }]);
  expect(await readRows(register, databasePath, "SELECT quantity_milli FROM stock_movement WHERE type = 'adjustment'")).toEqual([{ quantity_milli: -1_000 }]);
  expect(await readRows(register, databasePath, "SELECT json_extract(payload, '$.reason') AS reason FROM sync_outbox WHERE type = 'stock.adjusted'")).toEqual([{ reason: 'Conteo cíclico CC-0001' }]);
  expect(await readRows(register, databasePath, 'SELECT amount_cents, method, reference, cash_movement_id FROM supplier_payment')).toEqual([
    { amount_cents: 50_000, method: 'transfer', reference: 'SPEI 123', cash_movement_id: null },
  ]);
});
