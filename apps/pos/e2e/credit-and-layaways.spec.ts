import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

/** A sample product the register starts with. Written out here so a change in the list breaks this test. */
const HAMMER_CODE = '2000000000107';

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

async function query<Row>(register: ElectronApplication, databasePath: string, sql: string): Promise<Row[]> {
  return register.evaluate(
    (_electron, { path, text }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database.prepare(text).all();
      } finally {
        database.close();
      }
    },
    { path: databasePath, text: sql },
  ) as Promise<Row[]>;
}

/** Adds a customer from the customers dialog of the header, with the privacy notice accepted. */
async function addCustomer(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Clientes', exact: true }).click();
  const customers = page.getByRole('dialog', { name: 'Clientes' });
  await customers.getByRole('button', { name: 'Nuevo cliente' }).click();
  await customers.getByRole('textbox', { name: 'Nombre' }).fill(name);
  await customers.getByRole('checkbox', { name: 'El cliente aceptó el aviso de privacidad' }).check();
  await customers.getByRole('button', { name: 'Guardar cliente' }).click();
  await expect(customers.getByRole('button', { name: `Cuenta de ${name}` })).toBeVisible();
}

async function pickCustomer(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Asignar cliente' }).click();
  const picker = page.getByRole('dialog', { name: 'Cliente de la venta' });
  await picker.getByRole('textbox', { name: 'Buscar por nombre o teléfono' }).fill(name);
  await picker.getByRole('button', { name: `Elegir ${name}` }).click();
  await expect(page.getByLabel('Cliente de la venta')).toContainText(`Cliente: ${name}`);
}

/** An amount as a person types it, such as 104.40, worked out with whole cents. */
function typedAmount(cents: number): string {
  return `${String(Math.trunc(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
}

async function scanHammer(page: Page): Promise<void> {
  const lookup = page.getByRole('combobox', { name: 'Buscar producto' });
  await lookup.focus();
  await page.keyboard.type(HAMMER_CODE);
  await page.keyboard.press('Enter');
  // The lookup is asynchronous: go on only once the line is on the screen.
  await expect(page.getByRole('row', { name: /Martillo/u })).toBeVisible();
}

test('sells on credit up to the limit and takes a payment on account that counts in the cash (F2-09, F2-10)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);

  await addCustomer(page, 'Maestro Ramírez');
  const customers = page.getByRole('dialog', { name: 'Clientes' });
  await customers.getByRole('button', { name: 'Cuenta de Maestro Ramírez' }).click();
  await customers.getByRole('button', { name: 'Cambiar límite' }).click();
  await customers.getByRole('textbox', { name: 'Nuevo límite' }).fill('2000');
  await customers.getByRole('button', { name: 'Guardar límite' }).click();
  await expect(customers.getByLabel('Crédito del cliente')).toContainText('$2,000.00');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(customers).toHaveCount(0);

  await pickCustomer(page, 'Maestro Ramírez');
  await scanHammer(page);
  await page.keyboard.press('F12');
  await expect(page.getByRole('textbox', { name: 'A crédito' })).toBeVisible();
  await page.keyboard.press('F8');
  await page.keyboard.press('F2');
  await expect(page.getByText('¿Imprimir ticket?')).toBeVisible();
  await page.keyboard.press('Enter');

  await expect.poll(async () => (await query<{ kind: string }>(register, databasePath, 'SELECT kind FROM account_entry')).map(({ kind }) => kind)).toEqual(['charge']);
  const [charge] = await query<{ amount_cents: number }>(register, databasePath, 'SELECT amount_cents FROM account_entry');
  expect(await query(register, databasePath, "SELECT method FROM payment")).toEqual([{ method: 'account' }]);

  await page.getByRole('button', { name: 'Clientes', exact: true }).click();
  await customers.getByRole('button', { name: 'Cuenta de Maestro Ramírez' }).click();
  await customers.getByRole('button', { name: 'Abonar' }).click();
  await customers.getByRole('textbox', { name: 'Importe del abono' }).fill('50');
  await customers.getByRole('button', { name: 'Registrar abono' }).click();
  await expect(customers.getByRole('status')).toContainText('Abono de $50.00 registrado');
  await expect(customers.getByRole('table', { name: 'Estado de cuenta' })).toContainText('Abono');

  const entries = await query<{ kind: string; amount_cents: number; method: string | null }>(register, databasePath, 'SELECT kind, amount_cents, method FROM account_entry ORDER BY occurred_at');
  expect(entries).toEqual([
    { kind: 'charge', amount_cents: charge!.amount_cents, method: null },
    { kind: 'payment', amount_cents: 5_000, method: 'cash' },
  ]);
  const operations = await query<{ type: string }>(register, databasePath, "SELECT type FROM sync_outbox WHERE type IN ('sale.completed', 'account_payment.recorded') ORDER BY device_seq");
  expect(operations.map(({ type }) => type)).toEqual(['sale.completed', 'account_payment.recorded']);
});

test('sets goods aside with a deposit, takes the rest and hands them over as a sale (F2-08)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);

  await addCustomer(page, 'Doña Lupe');
  await page.keyboard.press('Escape');
  await pickCustomer(page, 'Doña Lupe');
  await scanHammer(page);
  await page.getByRole('button', { name: 'Apartar' }).click();
  const setAside = page.getByRole('dialog', { name: 'Apartar para Doña Lupe' });
  await setAside.getByRole('button', { name: 'Apartar' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Apartado A-0001' })).toBeVisible();
  await expect(page.getByLabel('Cliente de la venta')).toContainText('Sin cliente');

  // Nothing left the shelf yet: the goods are kept, not sold.
  expect(await query(register, databasePath, "SELECT * FROM stock_movement WHERE source = 'sale_line'")).toEqual([]);
  const [layaway] = await query<{ total_cents: number }>(register, databasePath, 'SELECT total_cents FROM layaway');
  const [deposit] = await query<{ amount_cents: number }>(register, databasePath, 'SELECT amount_cents FROM layaway_payment');
  const restCents = layaway!.total_cents - deposit!.amount_cents;

  await page.getByRole('button', { name: 'Apartados', exact: true }).click();
  const layaways = page.getByRole('dialog', { name: 'Apartados' });
  await layaways.getByRole('button', { name: 'Abrir A-0001' }).click();
  await layaways.getByRole('button', { name: 'Abonar' }).click();
  await layaways.getByRole('textbox', { name: 'Importe del abono' }).fill(typedAmount(restCents));
  await layaways.getByRole('button', { name: 'Registrar abono' }).click();
  await expect(layaways.getByRole('status')).toContainText('Falta $0.00');
  await layaways.getByRole('button', { name: 'Entregar mercancía' }).click();
  await expect(layaways.getByRole('status')).toContainText('entregado');

  expect(await query(register, databasePath, "SELECT p.method, p.amount_cents FROM payment p JOIN sale s ON s.id = p.sale_id WHERE s.status = 'completed'")).toEqual([
    { method: 'layaway', amount_cents: layaway!.total_cents },
  ]);
  expect(await query(register, databasePath, "SELECT quantity_milli FROM stock_movement WHERE source = 'sale_line'")).toEqual([{ quantity_milli: -1000 }]);
  expect((await query<{ status: string }>(register, databasePath, 'SELECT status FROM layaway_event ORDER BY occurred_at, id')).map(({ status }) => status)).toEqual(['open', 'delivered']);
});
