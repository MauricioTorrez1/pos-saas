import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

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

/** The sample products the register starts with. Written out here so a change in the list breaks these tests. */
const HAMMER_CODE = '2000000000107';
const HAMMER_CENTS = 11600;
/** Built from parts, so the secret scan does not take a test value for a real card number. */
const SAMPLE_CARD_NUMBER = ['4111', '1111', '1111', '1111'];

interface SavedRows {
  readonly sales: readonly { status: string; total_cents: number }[];
  readonly payments: readonly { method: string; amount_cents: number; reference: string | null }[];
  readonly countedSales: number;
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

function lookupBox(page: Page): Locator {
  return page.getByRole('combobox', { name: 'Buscar producto' });
}

function payment(page: Page): Locator {
  return page.getByRole('dialog', { name: /^(Cobrar|Venta registrada|Venta cobrada)$/ });
}

function status(page: Page): Locator {
  return page.getByRole('status', { name: 'Estado del cobro' });
}

function total(page: Page): Locator {
  return page.getByRole('status', { name: 'Total', exact: true });
}

/**
 * Enter on the finished sale starts the next one, and the dialog going away is the proof that it did. The register asks
 * whether to print the ticket by default (E1-59), and Enter answers «Imprimir».
 */
async function closeDone(page: Page): Promise<void> {
  await page.keyboard.press('Enter');
  await expect(payment(page)).toHaveCount(0);
}

/** A scanner is a keyboard that types a whole code at once and ends it with Enter. */
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

/** Opens the register, rings up a hammer with the scanner, and opens the payment screen with F12. */
async function startCheckout(launch: () => Promise<ElectronApplication>): Promise<{ register: ElectronApplication; page: Page }> {
  const register = await launch();
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();
  await scan(page, HAMMER_CODE);
  await expect(total(page)).toHaveText('$116.00');
  await page.keyboard.press('F12');
  await expect(payment(page)).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
  return { register, page };
}

async function readSavedRows(register: ElectronApplication, databasePath: string): Promise<SavedRows> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        sales: database.prepare('SELECT status, total_cents FROM sale ORDER BY id').all(),
        payments: database.prepare('SELECT method, amount_cents, reference FROM payment ORDER BY method').all(),
        countedSales: (database.prepare('SELECT count(*) AS total FROM counted_sale').get() as { total: number }).total,
      } as unknown as SavedRows;
    } finally {
      database.close();
    }
  }, databasePath);
}

test('charges a sale in cash and shows the change, using only the keyboard (RF-014)', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);
  // Cash is chosen when the screen opens, with the whole sale on it (E1-84); the first digit starts the cash received.
  await expect(status(page)).toHaveText('Pago exacto');

  await page.keyboard.type('150');
  await expect(status(page)).toHaveText('Cambio $34.00');
  await page.keyboard.press('F2');

  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Entrega $34.00 de cambio');
  await expect(payment(page)).toContainText('Folio T1-000001');
  await expect(payment(page)).toContainText('¿Imprimir ticket?');
  await expect(page.getByRole('button', { name: /^Imprimir/ })).toBeFocused();
  await closeDone(page);
  await expect(total(page)).toHaveText('$0.00');
  await expect(lookupBox(page)).toBeFocused();
  expect(await readSavedRows(register, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'completed', total_cents: HAMMER_CENTS }],
    payments: [{ method: 'cash', amount_cents: HAMMER_CENTS, reference: null }],
    countedSales: 1,
  });
});

test('records cash and a transfer with its reference as two parts of one sale (RF-015)', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);

  await page.keyboard.type('76');
  await page.keyboard.press('Enter');
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Escribe la referencia de la transferencia.');
  await page.keyboard.type('SPEI-778812');
  await expect(status(page)).toHaveText('Pago exacto');
  await page.keyboard.press('F2');

  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  expect(await readSavedRows(register, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'completed', total_cents: HAMMER_CENTS }],
    payments: [
      { method: 'cash', amount_cents: 7600, reference: null },
      { method: 'transfer', amount_cents: 4000, reference: 'SPEI-778812' },
    ],
    countedSales: 1,
  });
});

test('takes the whole sale by transfer with S', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);

  await page.keyboard.press('s');
  await expect(page.getByRole('textbox', { name: 'Transferencia', exact: true })).toHaveValue('116');
  await page.keyboard.type('SPEI-1');
  await page.keyboard.press('F2');

  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  const { payments } = await readSavedRows(register, testSalePaths(userDataDir).databasePath);
  expect(payments).toEqual([{ method: 'transfer', amount_cents: HAMMER_CENTS, reference: 'SPEI-1' }]);
});

test('records a card typed on the standalone terminal with its folio, and refuses a card number (RF-016)', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);

  await page.keyboard.press('t');
  await expect(page.getByRole('textbox', { name: 'Tarjeta', exact: true })).toHaveValue('116');
  await page.keyboard.type(SAMPLE_CARD_NUMBER.join(' '));
  await expect(status(page)).toContainText('número de tarjeta');
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText('Cobrar');
  await page.getByRole('textbox', { name: 'Folio de la terminal' }).fill('A48291');
  await page.keyboard.press('F2');

  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  expect(await readSavedRows(register, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'completed', total_cents: HAMMER_CENTS }],
    payments: [{ method: 'card_manual', amount_cents: HAMMER_CENTS, reference: 'A48291' }],
    countedSales: 1,
  });
});

test('gives the card its local folio, shows it before and after collecting, and the owner changes the prefix (E1-83)', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);
  const { databasePath } = testSalePaths(userDataDir);

  // A register without a business name and not connected yet: CAJA, the provisional register T1 and the first number.
  await page.keyboard.press('t');
  await expect(page.getByLabel('Folio local de la tarjeta')).toContainText('CAJAT10000001');
  await page.getByRole('textbox', { name: 'Folio de la terminal' }).fill('A48291');
  await page.keyboard.press('F2');
  await expect(page.getByLabel('Folio local de la tarjeta')).toHaveText('Folio de tarjeta CAJAT10000001');
  await closeDone(page);

  const readFolios = (): Promise<unknown> =>
    register.evaluate((_electron, path) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database.prepare('SELECT method, local_folio FROM payment ORDER BY rowid').all();
      } finally {
        database.close();
      }
    }, databasePath);
  expect(await readFolios()).toEqual([{ method: 'card_manual', local_folio: 'CAJAT10000001' }]);

  // The owner sets the prefix of the business; the number goes on.
  await page.keyboard.press('Shift+F9');
  await page.getByRole('tab', { name: 'Folio de tarjeta' }).click();
  await expect(page.getByLabel('Siguiente folio de tarjeta')).toHaveText('Siguiente folio: CAJAT10000002');
  await page.getByRole('textbox', { name: 'Prefijo del negocio' }).fill('1234');
  await page.getByRole('button', { name: 'Guardar prefijo' }).click();
  await expect(page.getByText('con al menos una letra, por ejemplo TLAP')).toBeVisible();
  await page.getByRole('textbox', { name: 'Prefijo del negocio' }).fill('tlap');
  await page.getByRole('button', { name: 'Guardar prefijo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Prefijo guardado' })).toContainText('TLAPT10000002');
  await page.keyboard.press('Escape');

  // Half in cash and half by card: only the card gets a folio.
  await expect(lookupBox(page)).toBeFocused();
  await scan(page, HAMMER_CODE);
  await expect(total(page)).toHaveText('$116.00');
  await page.keyboard.press('F12');
  await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
  await page.keyboard.type('16');
  await page.keyboard.press('Enter');
  await page.getByRole('radio', { name: 'Tarjeta' }).click();
  await expect(page.getByRole('textbox', { name: 'Tarjeta', exact: true })).toHaveValue('100');
  await page.getByRole('textbox', { name: 'Folio de la terminal' }).fill('B77');
  await page.keyboard.press('F2');
  await expect(page.getByLabel('Folio local de la tarjeta')).toHaveText('Folio de tarjeta TLAPT10000002');
  await closeDone(page);
  expect(await readFolios()).toEqual([
    { method: 'card_manual', local_folio: 'CAJAT10000001' },
    { method: 'cash', local_folio: null },
    { method: 'card_manual', local_folio: 'TLAPT10000002' },
  ]);
});

test('chooses the method with E, T and S, and ignores those letters inside a box (E1-84)', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);
  const method = (name: string): Locator => page.getByRole('radio', { name });
  await expect(method('Efectivo')).toHaveAttribute('aria-checked', 'true');

  await page.keyboard.press('T');
  await expect(method('Tarjeta')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('textbox', { name: 'Folio de la terminal' })).toBeFocused();
  // Inside the folio the letters are the folio: S, E and T are typed, and the method stays on card.
  await page.keyboard.type('SET-42');
  await expect(page.getByRole('textbox', { name: 'Folio de la terminal' })).toHaveValue('SET-42');
  await expect(method('Tarjeta')).toHaveAttribute('aria-checked', 'true');

  await method('Transferencia').focus();
  await page.keyboard.press('S');
  await expect(page.getByRole('textbox', { name: 'Transferencia', exact: true })).toHaveValue('116');
  await expect(page.getByRole('textbox', { name: 'Tarjeta', exact: true })).toHaveValue('');
  await page.keyboard.type('SPEI-9');
  await method('Efectivo').focus();
  await page.keyboard.press('e');
  await expect(page.getByRole('textbox', { name: 'Efectivo recibido' })).toHaveValue('116');
  await expect(page.getByRole('textbox', { name: 'Transferencia', exact: true })).toHaveValue('');
  await page.keyboard.press('F2');

  await expect(page.getByRole('status', { name: 'Cambio a entregar' })).toHaveText('Sin cambio');
  const { payments } = await readSavedRows(register, testSalePaths(userDataDir).databasePath);
  expect(payments).toEqual([{ method: 'cash', amount_cents: HAMMER_CENTS, reference: null }]);
});

test('does not complete a sale that is short, and a scanner Enter does not complete it either', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);

  await page.keyboard.type('100');
  await page.keyboard.press('F2');
  await page.keyboard.press('Enter');

  await expect(status(page)).toHaveText('Faltan $16.00');
  await expect(payment(page)).toBeVisible();
  expect(await readSavedRows(register, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'pending_payment', total_cents: HAMMER_CENTS }],
    payments: [],
    countedSales: 0,
  });
});

test('cancels the saved sale with Esc and keeps the products on the screen', async ({ userDataDir, launch }) => {
  const { register, page } = await startCheckout(launch);

  await page.keyboard.press('Escape');

  await expect(payment(page)).toHaveCount(0);
  await expect(total(page)).toHaveText('$116.00');
  await expect(lookupBox(page)).toBeFocused();
  expect(await readSavedRows(register, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'cancelled', total_cents: HAMMER_CENTS }],
    payments: [],
    countedSales: 0,
  });
});

test('asks for the payment method of a sale left pending when the register is killed in the payment screen', async ({
  userDataDir,
  launch,
}) => {
  const first = await startCheckout(launch);
  await forceClose(await readMainPid(first.register));

  const reopened = await launch();
  const page = await signInWindow(reopened, { hasPendingSales: true });
  const question = page.getByRole('dialog', { name: '¿Se cobró esta venta?' });
  await expect(question).toBeVisible();
  await page.keyboard.press('F2');
  await expect(question.getByRole('heading', { name: '¿Con qué se pagó?' })).toBeVisible();
  await page.keyboard.type('76');
  await page.keyboard.press('Enter');
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  await page.keyboard.type('SPEI-778812');
  await page.keyboard.press('F2');

  await expect(question).toHaveCount(0);
  expect(await readSavedRows(reopened, testSalePaths(userDataDir).databasePath)).toEqual({
    sales: [{ status: 'completed', total_cents: HAMMER_CENTS }],
    payments: [
      { method: 'cash', amount_cents: 7600, reference: null },
      { method: 'transfer', amount_cents: 4000, reference: 'SPEI-778812' },
    ],
    countedSales: 1,
  });
});

test('numbers the sales, asks before each ticket, and prints one that was not printed with F8 (RF-018, E1-59)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();
  await page.keyboard.press('F8');
  await expect(page.getByText('Todavía no hay ventas cobradas para reimprimir.')).toBeVisible();

  for (const [folio, answer] of [
    ['T1-000001', 'Enter'],
    ['T1-000002', 'n'],
  ] as const) {
    await scan(page, HAMMER_CODE);
    await expect(total(page)).toHaveText('$116.00');
    await page.keyboard.press('F12');
    await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
    await page.keyboard.type('116');
    await page.keyboard.press('F2');
    await expect(payment(page)).toContainText(`Folio ${folio}`);
    await expect(payment(page)).toContainText('¿Imprimir ticket?');
    // The sale is recorded before the question: the answer only decides the paper.
    await page.keyboard.press(answer);
    await expect(payment(page)).toHaveCount(0);
    await expect(lookupBox(page)).toBeFocused();
  }
  await page.keyboard.press('F8');

  await expect(page.getByText('Ticket T1-000002 reimpreso.')).toBeVisible();
  const entries = await register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return database
        .prepare("SELECT s.folio, a.action FROM audit_log a JOIN sale s ON s.id = a.entity_id WHERE a.action LIKE 'sale.ticket%' ORDER BY a.rowid")
        .all();
    } finally {
      database.close();
    }
  }, testSalePaths(userDataDir).databasePath);
  expect(entries).toEqual([
    { folio: 1, action: 'sale.ticket_not_printed' },
    { folio: 1, action: 'sale.ticket_printed' },
    { folio: 2, action: 'sale.ticket_not_printed' },
    { folio: 2, action: 'sale.ticket_printed' },
  ]);
});

test('refuses payment requests that do not follow the rules of the bridge', async ({ launch }) => {
  const page = await signInWindow(await launch());
  await expect(lookupBox(page)).toBeFocused();

  const refusals = await page.evaluate(async () => {
    const pos = window.pos as unknown as Record<string, (value: unknown) => Promise<unknown>>;
    const saleId = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d8e';
    const attempts = [
      pos.checkoutSale!('x'),
      pos.checkoutSale!({ saleId: 'x', cashReceivedCents: 100, transfers: [] }),
      pos.checkoutSale!({ saleId, cashReceivedCents: -1, transfers: [] }),
      pos.checkoutSale!({ saleId, cashReceivedCents: 100, transfers: [{ amountCents: 0, reference: 'a' }] }),
      pos.checkoutSale!({ saleId, cashReceivedCents: 100, transfers: [] }),
    ];
    return (await Promise.allSettled(attempts)).map(({ status }) => status);
  });

  expect(refusals).toEqual(['rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
});

test('sells an item that is not in the catalog with a typed price, writes who approved it, and moves no stock (RF-003)', async ({ userDataDir, launch }) => {
  const register = await launch();
  const page = await signInWindow(register);
  await expect(lookupBox(page)).toBeFocused();

  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog', { name: 'Artículo varios' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Qué es' }).fill('Tornillo suelto');
  await page.getByRole('textbox', { name: 'Precio de cada uno' }).fill('12.50');
  await page.getByRole('textbox', { name: 'Cantidad' }).fill('2');
  await page.keyboard.press('F2');
  await expect(total(page)).toHaveText('$25.00');

  // The keyboard goes back to the lookup box after the dialog of the item closes, and F12 is read there.
  await expect(lookupBox(page)).toBeFocused();
  await page.keyboard.press('F12');
  await expect(payment(page)).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
  await page.keyboard.type('25');
  await page.keyboard.press('F2');
  await expect(payment(page)).toContainText('Folio T1-000001');
  await closeDone(page);

  const rows = await register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        sales: database.prepare('SELECT status, total_cents FROM sale').all(),
        audit: database.prepare("SELECT action FROM audit_log WHERE entity <> 'cash_session' AND action NOT LIKE 'sale.ticket%'").all(),
        saleMovements: (database.prepare("SELECT count(*) AS total FROM stock_movement WHERE type = 'sale'").get() as { total: number }).total,
      };
    } finally {
      database.close();
    }
  }, testSalePaths(userDataDir).databasePath);
  expect(rows).toEqual({ sales: [{ status: 'completed', total_cents: 2500 }], audit: [{ action: 'sale.misc_item' }], saleMovements: 0 });
});
