import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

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

/** Sells one hammer in cash, which has no cost in the sample catalog. */
async function sellHammer(page: Page): Promise<void> {
  await page.keyboard.type(HAMMER_CODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status', { name: 'Total', exact: true })).toHaveText('$116.00');
  await page.keyboard.press('F12');
  await expect(page.getByRole('textbox', { name: 'Efectivo recibido' })).toBeFocused();
  await page.keyboard.type('116');
  await page.keyboard.press('F2');
  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('fills the cost of a product sold without one from the notice of the income statement, and reaches the list from «Inventario» (E1-76)', async ({ userDataDir, launch }) => {
  // A sale, the statement, the walk-through and the menu: more steps than the default half minute allows on a slow runner.
  test.setTimeout(90_000);
  const register = await launch();
  const page = await signInWindow(register);
  const { databasePath } = testSalePaths(userDataDir);
  const dashboard = page.locator('dialog[aria-labelledby="dashboard-title"]');
  const review = page.locator('dialog[aria-labelledby="missing-costs-title"]');
  await sellHammer(page);

  // F11 → «Estado de resultados»: the notice says the hammer was sold without cost, and its button opens the walk-through.
  await expect(async () => {
    if ((await dashboard.count()) === 0) {
      await page.keyboard.press('F11');
    }
    await expect(dashboard).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await dashboard.getByRole('tab', { name: 'Estado de resultados' }).click();
  await expect(dashboard.getByText(/1 producto\(s\) se vendieron sin costo/)).toBeVisible();
  await dashboard.getByRole('button', { name: 'Colocar costo' }).click();

  // The hammer was sold lately, so it comes first. Typing the cost with VAT works out the one without it.
  await expect(review.getByRole('heading', { name: HAMMER_NAME })).toBeVisible();
  await expect(review.getByRole('status', { name: 'Avance' })).toHaveText(/^1 de \d+$/u);
  await expect(review.getByRole('textbox', { name: 'Costo c/IVA' })).toBeFocused();
  await page.keyboard.type('58');
  await expect(review.getByRole('textbox', { name: 'Costo s/IVA' })).toHaveValue('50.00');
  await expect(review.getByRole('button', { name: /Terminar luego/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('e1-76-walk-through.png') });

  // Enter saves it and moves on; Esc keeps the rest for later and goes back to the statement, read again.
  await page.keyboard.press('Enter');
  await expect(review.getByRole('status', { name: 'Avance' })).toHaveText(/^2 de \d+$/u);
  await expect(review.getByRole('note')).toHaveText(`Guardé el costo de «${HAMMER_NAME}»: $50.00 sin IVA.`);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await expect(dashboard.getByRole('table', { name: 'Estado de resultados, vista general' })).toBeVisible();
  await expect(dashboard.getByText(/se vendieron sin costo/)).toHaveCount(0);

  // Saved as F10 saves a cost: on the product, before VAT, with the old and new value in the audit log.
  expect(await readRows(register, databasePath, `SELECT unit_cost_e6 AS cost FROM product WHERE name = '${HAMMER_NAME}'`)).toEqual([{ cost: 50_000_000 }]);
  expect(await readRows(register, databasePath, "SELECT detail FROM audit_log WHERE action = 'product.update'")).toEqual([
    { detail: expect.stringContaining(`${HAMMER_NAME}: cost no cost -> $50.00`) },
  ]);

  // «Inventario» → «Productos sin costo» lists the rest, without the hammer, and its key opens it too.
  await page.keyboard.press('Escape');
  await expect(dashboard).toHaveCount(0);
  await page.getByRole('button', { name: 'Inventario', exact: true }).click();
  await page.getByRole('menu', { name: 'Inventario' }).getByRole('menuitem', { name: /^Productos sin costo/u }).click();
  const list = review.getByRole('table', { name: 'Productos sin costo' });
  await expect(list).toBeVisible();
  await expect(list).not.toContainText(HAMMER_NAME);
  await page.screenshot({ path: test.info().outputPath('e1-76-list.png') });
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);

  await page.keyboard.press('Shift+F1');
  await expect(review.getByRole('table', { name: 'Productos sin costo' })).toBeVisible();
});
