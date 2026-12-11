import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow } from './register-harness.ts';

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

/** Sells hammers paid in cash, exact. */
async function sellHammers(page: Page, count: number, total: string): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.type(HAMMER_CODE);
    await page.keyboard.press('Enter');
  }
  await expect(page.getByRole('status', { name: 'Total', exact: true })).toHaveText(`$${total}.00`);
  await page.keyboard.press('F12');
  await expect(page.getByRole('textbox', { name: 'Efectivo recibido' })).toBeFocused();
  await page.keyboard.type(total);
  await page.keyboard.press('F2');
  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('F11 subtracts a cancelled sale and lists both sales of the day, the cancelled one marked (E1-68)', async ({ launch }) => {
  const register = await launch();
  const page = await signInWindow(register);

  await sellHammers(page, 1, '116');
  await sellHammers(page, 2, '232');

  await page.keyboard.press('F11');
  const dashboard = page.locator('dialog[aria-labelledby="dashboard-title"]');
  await expect(dashboard.getByLabel('Indicadores del periodo')).toContainText('Ventas totales (con IVA)$348.00');

  // From «Ventas del día», «Cancelar» hands the second ticket to «Ventas», which asks for the reason.
  await dashboard.getByRole('tab', { name: 'Ventas del día' }).click();
  const list = dashboard.getByRole('table', { name: 'Ventas del día' });
  await expect(list.locator('tbody tr')).toHaveCount(2);
  await list.getByRole('button', { name: 'Cancelar el ticket T1-000002' }).click();
  await expect(dashboard).toHaveCount(0);
  const history = page.getByRole('dialog');
  await history.getByRole('button', { name: 'Cancelar la venta T1-000002' }).click();
  await history.getByLabel('Motivo de la cancelación').fill('Se cobró dos veces');
  await history.getByRole('button', { name: 'Cancelar la venta T1-000002' }).click();
  await expect(history).toContainText('Venta T1-000002 cancelada.');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('F11');
  const indicators = dashboard.getByLabel('Indicadores del periodo');
  await expect(indicators).toContainText('Ventas totales (con IVA)$116.00');
  await expect(indicators).toContainText('Venta neta (con IVA)$116.00');
  await expect(indicators).toContainText('Tickets1');
  await expect(indicators).toContainText('Ventas canceladas1');

  await dashboard.getByRole('tab', { name: 'Ventas del día' }).click();
  await expect(list.locator('tbody tr')).toHaveCount(2);
  await expect(list.locator('tbody tr[data-status="cancelled"]')).toContainText('T1-000002');
  await expect(list.locator('tbody tr[data-status="cancelled"]')).toContainText('Cancelada');
  await expect(list.locator('tbody tr[data-status="completed"]')).toContainText('T1-000001');
  await expect(dashboard.getByRole('table', { name: 'Totales por forma de pago' }).getByRole('row', { name: /Efectivo/ })).toContainText('$116.00');
});
