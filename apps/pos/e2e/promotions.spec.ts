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

/** Products this test adds, with codes no sample product uses. */
const BRUSH = { id: '0194f000-0000-7000-8000-0000000000e1', code: '4000000000011', name: 'Brocha de 4 pulgadas', priceE4: 500_000 };
const ROLLER = { id: '0194f000-0000-7000-8000-0000000000e2', code: '4000000000028', name: 'Rodillo de felpa', priceE4: 650_000 };

const THREE_FOR_TWO = {
  id: '0194f000-0000-7000-8000-0000000000f1',
  definition: {
    schemaVersion: 2,
    name: '3x2 en brochas',
    active: true,
    priority: 10,
    stackable: false,
    validFrom: null,
    validUntil: null,
    target: { kind: 'products', productIds: [BRUSH.id] },
    condition: { minQuantityMilli: 0 },
    action: { type: 'buy_x_pay_y', buyQuantity: 3, payQuantity: 2 },
  },
};

const COMBO = {
  id: '0194f000-0000-7000-8000-0000000000f2',
  definition: {
    schemaVersion: 2,
    name: 'Combo pintor',
    active: true,
    priority: 10,
    stackable: false,
    validFrom: null,
    validUntil: null,
    target: { kind: 'products', productIds: [BRUSH.id, ROLLER.id] },
    condition: { minQuantityMilli: 0 },
    action: {
      type: 'bundle_price',
      items: [
        { productId: BRUSH.id, quantityMilli: 1000 },
        { productId: ROLLER.id, quantityMilli: 1000 },
      ],
      bundlePriceCents: 9_000,
    },
  },
};

interface Rule {
  readonly id: string;
  readonly definition: object;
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

/** Writes the products and the rule as the change feed would leave them in the register. */
async function seed(register: ElectronApplication, databasePath: string, rule: Rule): Promise<void> {
  await register.evaluate(
    (_electron, { path, tenant, products, promotion }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      try {
        database.exec('BEGIN IMMEDIATE');
        for (const product of products) {
          database
            .prepare(`INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp) VALUES (?, ?, ?, 'piece', ?, 'rate', 1600)`)
            .run(product.id, tenant, product.name, product.priceE4);
          database.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)').run(tenant, product.code, product.id);
        }
        database
          .prepare('INSERT INTO promotion_rule (id, tenant_id, revision, definition, updated_at) VALUES (?, ?, 1, ?, ?)')
          .run(promotion.id, tenant, JSON.stringify(promotion.definition), new Date().toISOString());
        database.exec('COMMIT');
      } finally {
        database.close();
      }
    },
    { path: databasePath, tenant: LOCAL_TENANT_ID, products: [BRUSH, ROLLER], promotion: rule },
  );
}

async function openWith(launch: () => Promise<ElectronApplication>, userDataDir: string, rule: Rule): Promise<{ register: ElectronApplication; page: Page }> {
  const register = await launch();
  await seed(register, testSalePaths(userDataDir).databasePath, rule);
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();
  return { register, page };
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

/** Pays the whole sale in cash with F12 and F2, as the cashier does. */
async function payExactCash(page: Page): Promise<void> {
  await page.keyboard.press('F12');
  await expect(payment(page)).toBeVisible();
  await expect(page.getByRole('status', { name: 'Estado del cobro' })).toHaveText('Pago exacto');
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText('Folio T1-000001');
}

async function savedLines(register: ElectronApplication, databasePath: string): Promise<unknown[]> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return database
        .prepare(
          `SELECT l.line_total_cents, l.promotion_base_cents, p.rule_name, p.discount_cents
           FROM sale_line l LEFT JOIN sale_line_promotion p ON p.sale_line_id = l.id ORDER BY l.line_number`,
        )
        .all();
    } finally {
      database.close();
    }
  }, databasePath);
}

test('charges a 3x2 offline, shows the saving on the line, and keeps it on the sale (F3-14)', async ({ userDataDir, launch }) => {
  const { register, page } = await openWith(launch, userDataDir, THREE_FOR_TWO);

  await page.keyboard.type('3*');
  await scan(page, BRUSH.code);

  await expect(total(page)).toHaveText('$100.00');
  await expect(page.locator('.line-promotion')).toHaveText(/3x2 en brochas: ahorras \$?50\.00/);
  await expect(page.getByText('Ahorro en promociones')).toBeVisible();

  await payExactCash(page);

  expect(await savedLines(register, testSalePaths(userDataDir).databasePath)).toEqual([
    { line_total_cents: 10_000, promotion_base_cents: 15_000, rule_name: '3x2 en brochas', discount_cents: 5_000 },
  ]);
});

test('charges a combo at its price and spreads the saving over its lines (F3-13, F3-14)', async ({ userDataDir, launch }) => {
  const { register, page } = await openWith(launch, userDataDir, COMBO);

  await scan(page, BRUSH.code);
  await scan(page, ROLLER.code);

  await expect(total(page)).toHaveText('$90.00');
  await expect(page.locator('.line-promotion')).toHaveCount(2);

  await payExactCash(page);

  // $25.00 off $115.00, by largest remainder over $50.00 and $65.00: $10.87 and $14.13 (ADR 0144).
  expect(await savedLines(register, testSalePaths(userDataDir).databasePath)).toEqual([
    { line_total_cents: 3_913, promotion_base_cents: 5_000, rule_name: 'Combo pintor', discount_cents: 1_087 },
    { line_total_cents: 5_087, promotion_base_cents: 6_500, rule_name: 'Combo pintor', discount_cents: 1_413 },
  ]);
});

const COUPON_ID = '0194f000-0000-7000-8000-0000000000c1';

/** Leaves two coupons as if the core had validated them online a moment ago (F3-15, ADR 0153). */
async function seedCoupons(register: ElectronApplication, databasePath: string): Promise<void> {
  const base = { schemaVersion: 1, active: true, validFrom: null, validUntil: null, maxRedemptions: null, maxPerBuyer: null };
  const coupons = [
    { id: COUPON_ID, definition: { ...base, code: 'VERANO10', name: 'Verano 10%', usage: 'multi_use', benefit: { kind: 'percent_off', percentBp: 1000, minOrderCents: 0 } } },
    { id: '0194f000-0000-7000-8000-0000000000c2', definition: { ...base, code: 'REGALO', name: 'Regalo', usage: 'single_use', benefit: { kind: 'amount_off', amountCents: 2_000, minOrderCents: 0 } } },
  ];
  await register.evaluate(
    (_electron, { path, tenant, rows }) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { timeout: 5_000 });
      try {
        for (const row of rows) {
          database
            .prepare('INSERT INTO coupon_cache (tenant_id, code, coupon_id, revision, definition, validated_at) VALUES (?, ?, ?, 1, ?, ?)')
            .run(tenant, row.definition.code, row.id, JSON.stringify(row.definition), new Date().toISOString());
        }
      } finally {
        database.close();
      }
    },
    { path: databasePath, tenant: LOCAL_TENANT_ID, rows: coupons },
  );
}

test('without internet refuses a coupon of one use and takes 10% off with one of many uses (F3-15)', async ({ userDataDir, launch }) => {
  const { register, page } = await openWith(launch, userDataDir, COMBO);
  const databasePath = testSalePaths(userDataDir).databasePath;
  await seedCoupons(register, databasePath);

  await page.keyboard.type('3*');
  await scan(page, BRUSH.code);
  await expect(total(page)).toHaveText('$150.00');

  await page.getByRole('button', { name: 'Aplicar cupón' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cupón de la venta' });
  await dialog.getByLabel('Código del cupón').fill('regalo');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('Sin internet no se puede usar un cupón de un solo uso. Cobra sin cupón o espera a que vuelva la conexión.');

  await dialog.getByLabel('Código del cupón').fill(' verano10 ');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Cupón de la venta')).toContainText('Cupón VERANO10 · Verano 10% · aceptado sin internet');
  await expect(total(page)).toHaveText('$135.00');

  await payExactCash(page);

  const saved = await register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const coupon = database.prepare('SELECT coupon_id, code, offline FROM sale_coupon').all();
      const outbox = database.prepare("SELECT payload FROM sync_outbox WHERE type = 'sale.completed'").all() as { payload: string }[];
      return { coupon, sent: outbox.map((row) => (JSON.parse(row.payload) as { coupon?: unknown }).coupon) };
    } finally {
      database.close();
    }
  }, databasePath);
  expect(saved.coupon).toEqual([{ coupon_id: COUPON_ID, code: 'VERANO10', offline: 1 }]);
  expect(saved.sent).toEqual([expect.objectContaining({ couponId: COUPON_ID, code: 'VERANO10', couponRevision: 1, offline: true })]);
});
