import { test as base, expect, type ElectronApplication } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, TEST_OWNER, testSalePaths } from './register-harness.ts';

const HAMMER_NAME = 'Martillo uña curva 16 oz';
// Monday 14 December 2026 at noon in Mexico City.
const MONDAY_NOON = Date.parse('2026-12-14T18:00:00Z');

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

test('sets a minimum in F10, chooses Monday, and on a Monday answers Sí and No and finds the draft (E1-70)', async ({ userDataDir, launch }) => {
  const register = await launch();
  // The main process decides which day it is: it is told it is a Monday, whatever day the test runs.
  // The clock keeps running from that moment, so the waits of the main process still end.
  await register.evaluate((_electron, moment) => {
    const realNow = Date.now.bind(Date);
    const offset = moment - realNow();
    Date.now = () => realNow() + offset;
  }, MONDAY_NOON);
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const orders = page.locator('dialog[aria-labelledby="order-title"]');

  // A supplier for the orders.
  await page.keyboard.press('Shift+F11');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  // The keys wait while the orders are being read, so F3 waits for the list.
  await expect(orders).toContainText('Todavía no has hecho ningún pedido.');
  await page.keyboard.press('F3');
  await page.getByRole('textbox', { name: 'Nombre del proveedor' }).fill('Ferretera del Centro');
  await page.keyboard.press('F2');
  await expect(orders).toContainText('Listo. El proveedor quedó guardado');
  // The keys wait while the list of suppliers is being read, so Esc waits for the list.
  await expect(page.getByRole('button', { name: 'Ferretera del Centro' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();

  // Monday is the order day, asked to the owner once the cash is open.
  await orders.getByRole('button', { name: /Día de pedido/ }).click();
  await expect(page.getByRole('heading', { name: 'Día de pedido' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Lunes' }).check();
  await page.keyboard.press('F2');
  await expect(orders).toContainText('Listo. Los días de pedido quedaron guardados.');
  await expect(orders).toContainText('todo lo que falta los lunes');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await orders.getByRole('button', { name: /^Cerrar/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The hammer has no stock; a minimum of 5 pieces makes it low. A second product gets one too, to answer «No».
  for (const name of [HAMMER_NAME, 'Desarmador']) {
    await page.keyboard.press('F10');
    await page.getByRole('textbox', { name: 'Producto' }).fill(name);
    await page.keyboard.press('Enter');
    const choice = page.getByRole('list', { name: 'Productos encontrados' }).getByRole('button').first();
    if (await choice.isVisible().catch(() => false)) {
      await choice.click();
    }
    await page.getByRole('textbox', { name: 'Mínimo de piezas (aviso de faltante)' }).fill('5');
    await page.getByRole('textbox', { name: 'Máximo (hasta dónde pedir, opcional)' }).fill('12');
    await page.getByRole('button', { name: 'Guardar mínimo' }).click();
    await expect(page.getByText(/o menos, el producto sale en la revisión del día de pedido/)).toBeVisible();
    await page.locator('dialog[aria-labelledby="product-panel-title"]').getByRole('button', { name: /^Cerrar/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  // Signing in again on a Monday with the cash open shows the notice, which never takes the screen from the sale.
  await page.getByRole('button', { name: /Salir/ }).click();
  await page.getByLabel('PIN', { exact: true }).fill(TEST_OWNER.pin);
  await page.keyboard.press('Enter');
  const notice = page.getByRole('status', { name: 'Día de pedido' });
  await expect(notice).toContainText('Hoy toca revisar el pedido: 2 productos');
  await expect(page.getByRole('combobox', { name: 'Buscar producto' })).toBeVisible();
  await notice.getByRole('button', { name: 'Revisar pedido' }).click();

  const review = page.locator('dialog[aria-labelledby="order-review-title"]');
  await expect(review.getByLabel('Avance')).toHaveText('1 de 2');
  const first = (await review.locator('.order-review-name').textContent()) ?? '';
  await review.getByRole('combobox', { name: 'Proveedor' }).selectOption({ label: 'Ferretera del Centro (sin código)' });
  await expect(review.getByRole('textbox', { name: 'Cantidad a pedir' })).toHaveValue('12');
  await review.getByRole('textbox', { name: 'Cantidad a pedir' }).fill('10');
  await page.keyboard.press('Enter');
  await expect(review.getByLabel('Avance')).toHaveText('2 de 2');
  await page.keyboard.press('Escape');
  await expect(review).toContainText('Ya contestaste los 2 productos');

  await page.keyboard.press('F2');
  await expect(review.getByRole('table', { name: 'Pedidos listos para enviar' })).toContainText('Ferretera del Centro');
  await review.getByRole('button', { name: 'Revisar y enviar PED-0001' }).click();

  // The draft has the product answered «Sí» with the quantity chosen, and nothing else.
  await expect(page.getByRole('table', { name: 'Renglones del pedido' })).toContainText(first);
  const lines = await readRows<{ description: string; quantity_milli: number; status: string }>(
    register,
    databasePath,
    'SELECT line.description, line.quantity_milli, purchase_order.status FROM purchase_order_line AS line JOIN purchase_order ON purchase_order.id = line.order_id',
  );
  expect(lines).toEqual([{ description: first, quantity_milli: 10_000, status: 'draft' }]);
  const answers = await readRows<{ review_day: string; decision: string }>(register, databasePath, 'SELECT review_day, decision FROM order_review_answer ORDER BY decision');
  expect(answers).toEqual([
    { review_day: '2026-12-14', decision: 'order' },
    { review_day: '2026-12-14', decision: 'skip' },
  ]);

  // Finished: the register does not ask again today.
  await orders.getByRole('button', { name: /^Volver/ }).click();
  await expect(page.getByRole('heading', { name: 'Pedido al proveedor' })).toBeVisible();
  await orders.getByRole('button', { name: /^Cerrar/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});
