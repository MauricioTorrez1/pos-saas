import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, TEST_OWNER } from './register-harness.ts';

/** The screens of the store (E1-67): the laptop at the counter and a full HD monitor. */
const SCREENS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;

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

/** Creates the owner on the first start and stops at the opening of the cash. */
async function signIn(register: ElectronApplication): Promise<Page> {
  const page = await register.firstWindow();
  await expect(page.getByRole('heading', { name: 'Bienvenido' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Tu nombre' }).fill(TEST_OWNER.name);
  await page.getByRole('textbox', { name: 'Elige un PIN' }).fill(TEST_OWNER.pin);
  await page.getByRole('textbox', { name: 'Repite el PIN' }).fill(TEST_OWNER.pin);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Buscar producto' })).toBeVisible();
  return page;
}

/** Gives the window the inner size of a screen, as the register would fill it there. */
async function resizeTo(register: ElectronApplication, page: Page, size: { readonly width: number; readonly height: number }): Promise<void> {
  await register.evaluate(({ BrowserWindow }, { width, height }) => {
    const [window] = BrowserWindow.getAllWindows();
    window?.unmaximize();
    window?.setContentSize(width, height);
  }, size);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);
}

/** @returns the height of an element, in pixels */
async function heightOf(page: Page, selector: string): Promise<number> {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) {
    throw new Error(`${selector} is not on the screen`);
  }
  return box.height;
}

test('keeps the top bar in one row and the notices slim, so the sale keeps the screen (E1-67)', async ({ launch }) => {
  const register = await launch();
  const page = await signIn(register);
  await page.getByRole('button', { name: /Solo administrar/ }).click();
  const notice = page.getByRole('status', { name: 'Caja sin abrir' });
  await expect(notice).toBeVisible();

  for (const size of SCREENS) {
    await resizeTo(register, page, size);

    // One row: the bar is as tall as one button and its padding, whatever the width.
    expect(await heightOf(page, '.register-header')).toBeLessThan(64);
    // The notice is a single slim line.
    expect(await heightOf(page, '.compact-notice')).toBeLessThan(52);
    // The sale keeps most of the screen.
    expect(await heightOf(page, 'main.sale')).toBeGreaterThan(size.height * 0.6);
    await page.screenshot({ path: test.info().outputPath(`e1-67-${size.width}x${size.height}.png`) });
  }

  await resizeTo(register, page, SCREENS[0]);
  await page.getByRole('button', { name: 'Venta', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Venta' });
  await expect(menu.getByRole('menuitem', { name: /^Ventas/u })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('e1-67-menu-venta.png') });

  // The arrows move, Esc closes it and the keyboard goes back to the lookup box.
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: /^Devolución/u })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Buscar producto' })).toBeFocused();

  // The keys keep working without the menu.
  await page.keyboard.press('F3');
  await expect(page.getByRole('dialog', { name: 'Abrir la caja' })).toBeVisible();
});
