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

/** A sample product the register starts with. Written out here so a change in the list breaks this test. */
const HAMMER_CODE = '2000000000107';
const MAESTRO = 'Maestro Ramírez';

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

/** Turns the points on (1 point per $10, worth $1) and creates a list with 10 % off. */
async function setUpClub(page: Page): Promise<void> {
  await chooseFromMenu(page, 'Clientes', 'Club de maestros');
  const club = page.getByRole('dialog', { name: 'Club de maestros' });
  await club.getByRole('button', { name: 'Puntos', exact: true }).click();
  const rules = club.getByRole('form', { name: 'Reglas de puntos' });
  await rules.getByRole('checkbox', { name: 'Los miembros ganan y canjean puntos' }).check();
  await rules.getByRole('textbox', { name: 'Pesos de compra por punto' }).fill('10');
  await rules.getByRole('textbox', { name: 'Valor de un punto al canjear (pesos)' }).fill('1');
  await rules.getByRole('button', { name: 'Guardar reglas' }).click();

  await club.getByRole('button', { name: 'Listas de precios', exact: true }).click();
  await club.getByRole('button', { name: 'Nueva lista' }).click();
  await club.getByRole('textbox', { name: 'Nombre de la lista' }).fill('Maestros');
  await club.getByRole('textbox', { name: 'Descuento sobre el precio público (%)' }).fill('10');
  await club.getByRole('button', { name: 'Guardar lista' }).click();
  await expect(club.getByRole('list', { name: 'Listas de precios' })).toContainText('Maestros');
  await page.keyboard.press('Escape');
  await expect(club).toHaveCount(0);
}

/** Adds the customer and enrolls him in the club with the list of maestros. */
async function enrollMaestro(page: Page): Promise<void> {
  await chooseFromMenu(page, 'Clientes', 'Clientes');
  const customers = page.getByRole('dialog', { name: 'Clientes' });
  await customers.getByRole('button', { name: 'Nuevo cliente' }).click();
  await customers.getByRole('textbox', { name: 'Nombre' }).fill(MAESTRO);
  await customers.getByRole('checkbox', { name: 'El cliente aceptó el aviso de privacidad' }).check();
  await customers.getByRole('button', { name: 'Guardar cliente' }).click();
  await customers.getByRole('button', { name: `Club de ${MAESTRO}` }).click();
  const enrollment = customers.getByRole('form', { name: 'Inscripción al club' });
  await enrollment.getByRole('textbox', { name: 'Oficio' }).fill('Plomero');
  await enrollment.getByRole('combobox', { name: 'Lista de precios' }).selectOption({ label: 'Maestros' });
  await enrollment.getByRole('button', { name: 'Inscribir al club' }).click();
  await expect(customers.getByRole('alert')).toContainText(`${MAESTRO} quedó en el club.`);
  await customers.getByRole('button', { name: 'Volver a clientes' }).click();
  await page.keyboard.press('Escape');
  await expect(customers).toHaveCount(0);
}

async function sellHammerToMaestro(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Asignar cliente' }).click();
  const picker = page.getByRole('dialog', { name: 'Cliente de la venta' });
  await picker.getByRole('textbox', { name: 'Buscar por nombre o teléfono' }).fill(MAESTRO);
  await picker.getByRole('button', { name: `Elegir ${MAESTRO}` }).click();
  await expect(page.getByLabel('Cliente de la venta')).toContainText('precio Maestros');
  const lookup = page.getByRole('combobox', { name: 'Buscar producto' });
  await lookup.focus();
  await page.keyboard.type(HAMMER_CODE);
  await page.keyboard.press('Enter');
  // The lookup is asynchronous: go on only once the line is on the screen.
  await expect(page.getByRole('row', { name: /Martillo/u })).toContainText('público');
}

/** Collects the open sale with cash for whatever the points do not cover, and answers the ticket question. */
async function collect(page: Page, points: number): Promise<void> {
  await page.keyboard.press('F12');
  await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
  if (points > 0) {
    await page.getByRole('textbox', { name: 'Puntos a canjear' }).fill(String(points));
  }
  // Cash is chosen when it opens and takes whatever the points leave (E1-84).
  await page.keyboard.press('F2');
  await expect(page.getByText('¿Imprimir ticket?')).toBeVisible();
  await page.keyboard.press('Enter');
}

test('enrolls a maestro, sells to him at his price, and he earns points and spends them (F2-06)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);

  await setUpClub(page);
  await enrollMaestro(page);
  await sellHammerToMaestro(page);
  await collect(page, 0);

  const [hammer] = await query<{ unit_price_e4: number }>(register, databasePath, `SELECT unit_price_e4 FROM product WHERE name LIKE 'Martillo%' LIMIT 1`);
  const [line] = await query<{ unit_price_e4: number }>(register, databasePath, 'SELECT unit_price_e4 FROM sale_line');
  // 10 % off the public price, rounded to whole cents.
  expect(line!.unit_price_e4).toBe(Math.round((hammer!.unit_price_e4 * 0.9) / 100) * 100);
  const [sale] = await query<{ total_cents: number }>(register, databasePath, "SELECT total_cents FROM sale WHERE status = 'completed'");
  const earned = Math.floor(sale!.total_cents / 1_000);
  await expect
    .poll(async () => query<{ kind: string; points: number }>(register, databasePath, 'SELECT kind, points FROM loyalty_entry ORDER BY occurred_at, rowid'))
    .toEqual([{ kind: 'earn', points: earned }]);

  await sellHammerToMaestro(page);
  await collect(page, 2);
  await expect
    .poll(async () => query<{ method: string; amount_cents: number }>(register, databasePath, 'SELECT method, amount_cents FROM payment ORDER BY rowid'))
    .toHaveLength(3);
  expect(await query(register, databasePath, "SELECT amount_cents FROM payment WHERE method = 'points'")).toEqual([{ amount_cents: 200 }]);

  await expect
    .poll(async () => (await query<{ kind: string }>(register, databasePath, 'SELECT kind FROM loyalty_entry ORDER BY occurred_at, rowid')).map(({ kind }) => kind))
    .toEqual(['earn', 'redeem', 'earn']);
  expect(await query(register, databasePath, "SELECT points FROM loyalty_entry WHERE kind = 'redeem'")).toEqual([{ points: -2 }]);
  const operations = await query<{ type: string }>(register, databasePath, "SELECT type FROM sync_outbox WHERE type = 'loyalty_entry.recorded'");
  expect(operations).toHaveLength(3);
});
