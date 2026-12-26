import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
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

/** An ice-cream shop: two products made to order or with toppings, and the ingredients they take (F4-13, F4-14). */
const FLOUR = { id: '0194f000-0000-7000-8000-00000000f001', name: 'Harina de trigo', unit: 'kilogram', priceE4: 300_000, sellable: 0 };
const NUTELLA_JAR = { id: '0194f000-0000-7000-8000-00000000f003', name: 'Nutella 3 kg', unit: 'kilogram', priceE4: 2_500_000, sellable: 1 };
const CREPE = { id: '0194f000-0000-7000-8000-00000000c001', code: '4000000000301', name: 'Crepa de fresa', unit: 'piece', priceE4: 600_000, sellable: 1 };
const WAFFLE = { id: '0194f000-0000-7000-8000-00000000c002', code: '4000000000318', name: 'Waffle', unit: 'piece', priceE4: 500_000, sellable: 1 };
const TOPPINGS = '0194f000-0000-7000-8000-00000000b001';
const NUTELLA = '0194f000-0000-7000-8000-00000000a001';
const CHAMOY = '0194f000-0000-7000-8000-00000000a002';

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

/** Writes the products, the recipe and the toppings as the change feed would leave them in the register. */
async function seed(register: ElectronApplication, databasePath: string): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, products, ids }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      try {
        database.exec('BEGIN IMMEDIATE');
        for (const product of products) {
          database
            .prepare(`INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, sellable) VALUES (?, ?, ?, ?, ?, 'rate', 1600, ?)`)
            .run(product.id, tenant, product.name, product.unit, product.priceE4, product.sellable);
          const { code } = product as { readonly code?: string };
          if (code !== undefined) {
            database.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)').run(tenant, code, product.id);
          }
        }
        database
          .prepare('INSERT INTO product_recipe_item (tenant_id, product_id, ingredient_id, position, unit, quantity_milli) VALUES (?, ?, ?, 1, ?, 80)')
          .run(tenant, ids.crepe, ids.flour, 'kilogram');
        database
          .prepare('INSERT INTO product_modifier_group (id, tenant_id, product_id, position, name, min_selections, max_selections) VALUES (?, ?, ?, 1, ?, 0, 2)')
          .run(ids.toppings, tenant, ids.waffle, 'Toppings');
        const option = database.prepare('INSERT INTO product_modifier_option (id, tenant_id, group_id, position, name, price_cents) VALUES (?, ?, ?, ?, ?, ?)');
        option.run(ids.nutella, tenant, ids.toppings, 1, 'Nutella', 1_500);
        option.run(ids.chamoy, tenant, ids.toppings, 2, 'Chamoy', 0);
        database
          .prepare('INSERT INTO product_modifier_option_ingredient (option_id, ingredient_id, tenant_id, position, unit, quantity_milli) VALUES (?, ?, ?, 1, ?, 30)')
          .run(ids.nutella, ids.jar, tenant, 'kilogram');
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    {
      path: databasePath,
      tenant: LOCAL_TENANT_ID,
      products: [FLOUR, NUTELLA_JAR, CREPE, WAFFLE],
      ids: { crepe: CREPE.id, waffle: WAFFLE.id, flour: FLOUR.id, jar: NUTELLA_JAR.id, toppings: TOPPINGS, nutella: NUTELLA, chamoy: CHAMOY },
    },
  );
}

function lookupBox(page: Page): Locator {
  return page.getByRole('combobox', { name: 'Buscar producto' });
}

function total(page: Page): Locator {
  return page.getByRole('status', { name: 'Total', exact: true });
}

function payment(page: Page): Locator {
  return page.getByRole('dialog', { name: /^(Cobrar|Venta registrada|Venta cobrada)$/ });
}

/** A scanner is a keyboard that types a whole code at once and ends it with Enter. */
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

async function stockMovements(register: ElectronApplication, databasePath: string): Promise<unknown[]> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return database
        .prepare(`SELECT p.name, m.quantity_milli, m.source FROM stock_movement m JOIN product p ON p.id = m.product_id WHERE m.type = 'sale' ORDER BY p.name`)
        .all();
    } finally {
      database.close();
    }
  }, databasePath);
}

test('sells a crepe by its recipe and a waffle with Nutella, offline, and moves their ingredients (F4-13, F4-14)', async ({ userDataDir, launch }) => {
  const register = await launch();
  await seed(register, testSalePaths(userDataDir).databasePath);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();

  await page.keyboard.type('2*');
  await scan(page, CREPE.code);
  await expect(total(page)).toHaveText('$120.00');

  await scan(page, WAFFLE.code);
  const extras = page.getByRole('dialog', { name: 'Extras de Waffle' });
  await expect(extras).toBeVisible();
  await page.keyboard.press('1');
  await expect(extras.getByRole('status')).toHaveText('Extras: +$15.00 por pieza');
  // Keys closer together than a person types are a scanner, and the picker ignores them.
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await expect(extras).toBeHidden();
  await expect(page.locator('.line-modifier')).toHaveText('+ Nutella $15.00');
  await expect(total(page)).toHaveText('$185.00');

  // An ingredient that is never rung up is not offered.
  await page.keyboard.type('harina');
  await expect(page.getByRole('option', { name: /Harina de trigo/ })).toHaveCount(0);
  await lookupBox(page).fill('');

  await page.keyboard.press('F12');
  await expect(payment(page)).toBeVisible();
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText('Folio T1-000001');

  expect(await stockMovements(register, testSalePaths(userDataDir).databasePath)).toEqual([
    { name: 'Harina de trigo', quantity_milli: -160, source: 'sale_line_ingredient' },
    { name: 'Nutella 3 kg', quantity_milli: -30, source: 'sale_line_ingredient' },
    { name: 'Waffle', quantity_milli: -1_000, source: 'sale_line' },
  ]);
});
