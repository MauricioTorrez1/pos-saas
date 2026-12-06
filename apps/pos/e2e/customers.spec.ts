import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

/** A sample product the register starts with. Written out here so a change in the list breaks this test. */
const HAMMER_CODE = '2000000000107';

interface CustomerRows {
  readonly customers: readonly { id: string; name: string; phone: string | null; privacy_notice_version: number }[];
  readonly sales: readonly { customer_id: string | null }[];
  readonly operations: readonly { type: string; payload: string }[];
}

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

function picker(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Cliente de la venta' });
}

async function readRows(register: ElectronApplication, databasePath: string): Promise<CustomerRows> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        customers: database.prepare('SELECT id, name, phone, privacy_notice_version FROM customer').all(),
        sales: database.prepare("SELECT customer_id FROM sale WHERE status = 'completed'").all(),
        operations: database.prepare("SELECT type, payload FROM sync_outbox WHERE type IN ('customer.upserted', 'sale.completed') ORDER BY device_seq").all(),
      } as unknown as CustomerRows;
    } finally {
      database.close();
    }
  }, databasePath);
}

test('adds a customer at the counter with the privacy notice, sells to them and shows the purchase in their history (F2-04, F2-05)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);

  await page.getByRole('button', { name: 'Asignar cliente' }).click();
  await expect(picker(page)).toBeVisible();
  await picker(page).getByRole('button', { name: 'Nuevo cliente' }).click();
  await picker(page).getByRole('textbox', { name: 'Nombre' }).fill('Juan Pérez');
  await picker(page).getByRole('textbox', { name: 'Teléfono' }).fill('55 1234 5678');
  await picker(page).getByRole('button', { name: 'Guardar cliente' }).click();
  await expect(picker(page)).toContainText('aceptar el aviso de privacidad');
  expect((await readRows(register, databasePath)).customers).toEqual([]);

  await picker(page).getByRole('checkbox', { name: 'El cliente aceptó el aviso de privacidad' }).check();
  await picker(page).getByRole('button', { name: 'Guardar cliente' }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByLabel('Cliente de la venta')).toContainText('Cliente: Juan Pérez');

  const lookup = page.getByRole('combobox', { name: 'Buscar producto' });
  await lookup.focus();
  await page.keyboard.type(HAMMER_CODE);
  await page.keyboard.press('Enter');
  // The lookup is asynchronous: charge only once the line is on the screen.
  await expect(page.getByRole('row', { name: /Martillo/u })).toBeVisible();
  await page.keyboard.press('F12');
  await expect(page.getByRole('textbox', { name: 'Efectivo recibido' })).toBeFocused();
  await page.keyboard.type('500');
  await page.keyboard.press('F2');
  await expect(page.getByText('¿Imprimir ticket?')).toBeVisible();
  await page.keyboard.press('Enter');

  await expect.poll(async () => (await readRows(register, databasePath)).sales.length).toBe(1);
  const rows = await readRows(register, databasePath);
  expect(rows.customers).toEqual([{ id: expect.any(String), name: 'Juan Pérez', phone: '5512345678', privacy_notice_version: 1 }]);
  const customerId = rows.customers[0]!.id;
  expect(rows.sales).toEqual([{ customer_id: customerId }]);
  expect(rows.operations.map(({ type }) => type)).toEqual(['customer.upserted', 'sale.completed']);
  expect(JSON.parse(rows.operations[1]!.payload)).toMatchObject({ customerId });
  // The next sale starts without a customer.
  await expect(page.getByLabel('Cliente de la venta')).toContainText('Sin cliente');

  await expect(lookup).toBeFocused();
  await page.getByRole('button', { name: 'Clientes', exact: true }).click();
  const customers = page.getByRole('dialog', { name: 'Clientes' });
  await customers.getByRole('textbox', { name: 'Buscar por nombre o teléfono' }).fill('juan perez');
  await customers.getByRole('button', { name: 'Ver Juan Pérez' }).click();
  await expect(customers.getByRole('table', { name: 'Historial del cliente' })).toContainText('Compra');
  await expect(customers).toContainText('Versión 1');
});
