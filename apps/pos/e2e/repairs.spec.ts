import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { LOCAL_TENANT_ID } from '../src/main/local-store/local-tenant';
import {
  createTemporaryUserData,
  forceClose,
  insertTestProducts,
  launchRegister,
  readMainPid,
  recordStartupOptions,
  removeTemporaryUserData,
  signInWindow,
  testSalePaths,
} from './register-harness.ts';

/** A folio of this register before it is connected to the core: the prefix of the business, R, the provisional T1. */
const FIRST_FOLIO = /^[A-Z0-9]{4}-RT1-00001$/u;

interface RepairRows {
  readonly folios: readonly string[];
  readonly changes: readonly { from_status: string; to_status: string; estimate_cents: number | null }[];
  readonly outbox: readonly string[];
  readonly depositMovements: readonly { kind: string; amount_cents: number; reason: string }[];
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

function panel(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Reparaciones' });
}

async function readRows(register: ElectronApplication, databasePath: string): Promise<RepairRows> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        folios: database.prepare('SELECT folio FROM repair_order ORDER BY folio').all().map((row) => (row as { folio: string }).folio),
        changes: database.prepare('SELECT from_status, to_status, estimate_cents FROM repair_status_change ORDER BY changed_at, step').all(),
        outbox: database.prepare("SELECT type FROM sync_outbox WHERE type LIKE 'repair_order.%' ORDER BY device_seq").all().map((row) => (row as { type: string }).type),
        depositMovements: database.prepare("SELECT kind, amount_cents, reason FROM cash_movement WHERE reason LIKE '%reparación%'").all(),
      } as unknown as RepairRows;
    } finally {
      database.close();
    }
  }, databasePath);
}

async function receiveDevice(page: Page, fields: { name: string; phone: string; device: string; fault: string; estimate?: string; deposit?: string }): Promise<void> {
  await panel(page).getByRole('button', { name: 'Recibir equipo' }).click();
  await panel(page).getByRole('textbox', { name: 'Nombre del cliente' }).fill(fields.name);
  await panel(page).getByRole('textbox', { name: 'Teléfono' }).fill(fields.phone);
  await panel(page).getByRole('textbox', { name: 'Equipo' }).fill(fields.device);
  await panel(page).getByRole('textbox', { name: 'Falla que reporta' }).fill(fields.fault);
  await panel(page).getByRole('textbox', { name: 'Presupuesto estimado' }).fill(fields.estimate ?? '');
  await panel(page).getByRole('textbox', { name: 'Anticipo en efectivo' }).fill(fields.deposit ?? '');
  await panel(page).getByRole('button', { name: 'Guardar e imprimir' }).click();
}

test('receives a device offline with a folio and a deposit, moves it only through valid states, and keeps the folios unique after a restart (F2-17, F2-19)', async ({
  userDataDir,
  launch,
}) => {
  // Two launches of the register, each with its sign-in, take longer than the default half minute.
  test.setTimeout(120_000);
  const { databasePath } = testSalePaths(userDataDir);
  let register = await launch();
  let page = await signInWindow(register);

  await page.keyboard.press('Control+F1');
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toContainText('No hay equipos en el taller.');
  await receiveDevice(page, { name: 'Rosa Martínez', phone: '55 1234 5678', device: 'Taladro Truper 1/2', fault: 'No enciende', estimate: '450', deposit: '200' });

  const heading = panel(page).getByRole('heading', { level: 3 });
  await expect(heading).toContainText('Recibido');
  const folio = (await heading.textContent())!.split(' ')[0]!;
  expect(folio).toMatch(FIRST_FOLIO);
  await expect(panel(page)).toContainText(`Orden ${folio} recibida.`);

  // Without a printer the receipt shows on screen, with the folio and the deposit for the customer.
  await panel(page).getByRole('button', { name: 'Ver e imprimir comprobante' }).click();
  const preview = panel(page).getByLabel('Vista del comprobante', { exact: true });
  await expect(preview).toContainText('ORDEN DE REPARACIÓN');
  await expect(preview).toContainText(folio);
  await expect(preview).toContainText('Anticipo');
  await expect(preview).toContainText('$200.00');
  await panel(page).getByRole('button', { name: 'Cerrar vista' }).click();

  // A received order offers only its valid next states: it can not be delivered yet.
  await expect(panel(page).getByRole('button', { name: 'Entregar al cliente' })).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Empezar diagnóstico' }).click();
  await panel(page).getByRole('button', { name: 'Confirmar: En diagnóstico' }).click();
  await expect(heading).toContainText('En diagnóstico');

  await panel(page).getByRole('button', { name: 'Registrar presupuesto' }).click();
  await panel(page).getByRole('button', { name: 'Confirmar: Cotizado' }).click();
  await expect(panel(page)).toContainText('Escribe el presupuesto');
  await panel(page).getByRole('textbox', { name: 'Presupuesto', exact: true }).fill('520');
  await panel(page).getByRole('button', { name: 'Confirmar: Cotizado' }).click();
  await expect(heading).toContainText('Cotizado');
  await expect(panel(page).getByRole('region', { name: 'Historial de la orden' })).toContainText('Presupuesto $520.00');

  const rows = await readRows(register, databasePath);
  expect(rows.changes).toEqual([
    { from_status: 'received', to_status: 'diagnosing', estimate_cents: null },
    { from_status: 'diagnosing', to_status: 'quoted', estimate_cents: 52_000 },
  ]);
  expect(rows.outbox).toEqual(['repair_order.received', 'repair_order.status_changed', 'repair_order.status_changed']);
  expect(rows.depositMovements).toEqual([{ kind: 'in', amount_cents: 20_000, reason: `Anticipo de reparación ${folio}` }]);

  // The register goes off as in a power cut: closing it the normal way would ask for the cut of the day.
  await forceClose(await readMainPid(register));

  // After a restart, still offline, the next device gets the next folio and the search finds each one by its number.
  register = await launch();
  page = await signInWindow(register);
  await page.keyboard.press('Control+F1');
  await receiveDevice(page, { name: 'Juan Pérez', phone: '5598765432', device: 'Esmeril de banco', fault: 'Vibra mucho' });
  await expect(panel(page).getByRole('heading', { level: 3 })).toContainText(folio.replace('00001', '00002'));
  await panel(page).getByRole('button', { name: 'Volver a la lista' }).click();

  const search = panel(page).getByRole('textbox', { name: 'Buscar por folio, número, cliente, teléfono o equipo' });
  await search.fill('1');
  await expect(panel(page).getByRole('row')).toHaveCount(2);
  await expect(panel(page).getByRole('row', { name: new RegExp(folio) })).toContainText('Cotizado');
  await search.fill('esmeril');
  await expect(panel(page).getByRole('row', { name: /00002/ })).toContainText('Recibido');

  expect((await readRows(register, databasePath)).folios).toEqual([folio, folio.replace('00001', '00002')]);
});

interface WorkshopRows {
  readonly parts: readonly { quantity_milli: number }[];
  readonly partMovements: readonly { type: string; quantity_milli: number }[];
  readonly deliveries: readonly { total_cents: number; deposit_cents: number; balance_cents: number; warranty_days: number; warranty_until: string | null }[];
  readonly cashIn: readonly { amount_cents: number; reason: string }[];
  readonly outbox: readonly { type: string; payload: string }[];
}

async function readWorkshop(register: ElectronApplication, databasePath: string): Promise<WorkshopRows> {
  return register.evaluate((_electron, path) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        parts: database.prepare('SELECT quantity_milli FROM repair_part ORDER BY used_at, id').all(),
        partMovements: database.prepare("SELECT type, quantity_milli FROM stock_movement WHERE source = 'repair_part' ORDER BY occurred_at, id").all(),
        deliveries: database.prepare('SELECT total_cents, deposit_cents, balance_cents, warranty_days, warranty_until FROM repair_delivery').all(),
        cashIn: database.prepare("SELECT amount_cents, reason FROM cash_movement WHERE kind = 'in' AND reason LIKE '%reparación%' ORDER BY recorded_at, id").all(),
        outbox: database.prepare("SELECT type, payload FROM sync_outbox WHERE type LIKE 'repair_order.%' ORDER BY device_seq").all(),
      } as unknown as WorkshopRows;
    } finally {
      database.close();
    }
  }, databasePath);
}

test('takes a spare part out of the stock, puts one back, and delivers the device charging the balance with a warranty (F2-22, F2-23)', async ({ userDataDir, launch }) => {
  test.setTimeout(90_000);
  const { databasePath } = testSalePaths(userDataDir);
  const register = await launch();
  const page = await signInWindow(register);
  const [code] = await insertTestProducts(register, databasePath, LOCAL_TENANT_ID, 1);

  await page.keyboard.press('Control+F1');
  await receiveDevice(page, { name: 'Rosa Martínez', phone: '5512345678', device: 'Taladro Truper 1/2', fault: 'No enciende', estimate: '450', deposit: '200' });
  const heading = panel(page).getByRole('heading', { level: 3 });
  const folio = (await heading.textContent())!.split(' ')[0]!;
  // Before the repair starts there is nowhere to add a part.
  await expect(panel(page).getByRole('textbox', { name: 'Agregar refacción a la orden' })).toHaveCount(0);

  for (const [action, target] of [['Empezar diagnóstico', 'En diagnóstico'], ['Registrar presupuesto', 'Cotizado'], ['Aprobado: reparar', 'En reparación']] as const) {
    await panel(page).getByRole('button', { name: action }).click();
    if (target === 'Cotizado') {
      await panel(page).getByRole('textbox', { name: 'Presupuesto', exact: true }).fill('520');
    }
    await panel(page).getByRole('button', { name: `Confirmar: ${target}` }).click();
    await expect(heading).toContainText(target);
  }

  // The part is scanned by its code, two pieces go into the drill, and one goes back to the shelf.
  const lookup = panel(page).getByRole('textbox', { name: 'Agregar refacción a la orden' });
  await lookup.fill(code!);
  await lookup.press('Enter');
  const quantity = panel(page).getByRole('textbox', { name: /^Cantidad de / });
  await quantity.fill('2');
  await panel(page).getByRole('button', { name: 'Agregar refacción' }).click();
  const parts = panel(page).getByRole('region', { name: 'Refacciones' });
  await expect(parts.getByRole('row', { name: /2 pza/ })).toBeVisible();
  await expect(panel(page)).toContainText('salió del inventario');
  await lookup.fill(code!);
  await lookup.press('Enter');
  await quantity.fill('1');
  await panel(page).getByRole('button', { name: 'Agregar refacción' }).click();
  await expect(parts.getByRole('row', { name: /3 pza/ })).toBeVisible();
  await parts.getByRole('button', { name: /^Regresar .* al inventario$/u }).click();
  await expect(parts).toContainText('Todavía no se usa ninguna refacción.');
  await lookup.fill(code!);
  await lookup.press('Enter');
  await quantity.fill('2');
  await panel(page).getByRole('button', { name: 'Agregar refacción' }).click();
  await expect(parts.getByRole('row', { name: /2 pza/ })).toBeVisible();

  await panel(page).getByRole('button', { name: 'Marcar listo' }).click();
  await panel(page).getByRole('button', { name: 'Confirmar: Listo' }).click();
  await expect(heading).toContainText('Listo');
  await expect(lookup).toHaveCount(0);

  // The delivery starts at the quote, takes off the deposit, and works out the change of what the customer pays with.
  await panel(page).getByRole('button', { name: 'Entregar al cliente' }).click();
  const delivery = panel(page).getByRole('region', { name: 'Entregar al cliente' });
  await expect(delivery.getByRole('textbox', { name: 'Total de la reparación' })).toHaveValue('520');
  await expect(delivery.getByLabel('A cobrar en efectivo', { exact: true })).toHaveText('$320.00');
  await delivery.getByRole('textbox', { name: 'Paga con (efectivo)' }).fill('500');
  await expect(delivery.getByLabel('Cambio', { exact: true })).toHaveText('$180.00');
  await expect(delivery.getByRole('textbox', { name: 'Garantía (días)' })).toHaveValue('30');
  await delivery.getByRole('button', { name: 'Cobrar y entregar' }).click();

  await expect(heading).toContainText('Entregado');
  await expect(panel(page)).toContainText(`La orden ${folio} quedó «Entregado».`);
  await expect(panel(page).locator('.repair-facts').first()).toContainText('Vigente');
  await panel(page).getByRole('button', { name: 'Ver e imprimir comprobante' }).click();
  const preview = panel(page).getByLabel('Vista del comprobante', { exact: true });
  await expect(preview).toContainText('ENTREGA DE REPARACIÓN');
  await expect(preview).toContainText('Cobrado');
  await expect(preview).toContainText('$320.00');
  await expect(preview).toContainText('Garantía 30 días');

  const rows = await readWorkshop(register, databasePath);
  expect(rows.parts.map(({ quantity_milli }) => quantity_milli)).toEqual([2_000, 1_000, -3_000, 2_000]);
  expect(rows.partMovements).toEqual([
    { type: 'repair_part', quantity_milli: -2_000 },
    { type: 'repair_part', quantity_milli: -1_000 },
    { type: 'repair_part', quantity_milli: 3_000 },
    { type: 'repair_part', quantity_milli: -2_000 },
  ]);
  expect(rows.deliveries).toEqual([{ total_cents: 52_000, deposit_cents: 20_000, balance_cents: 32_000, warranty_days: 30, warranty_until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u) }]);
  expect(rows.cashIn).toEqual([
    { amount_cents: 20_000, reason: `Anticipo de reparación ${folio}` },
    { amount_cents: 32_000, reason: `Cobro de reparación ${folio}` },
  ]);
  expect(rows.outbox.filter(({ type }) => type === 'repair_order.part_used')).toHaveLength(4);
  const delivered = rows.outbox.map(({ payload }) => JSON.parse(payload) as { toStatus?: string; delivery?: { balanceCents: number } }).find(({ toStatus }) => toStatus === 'delivered');
  expect(delivered?.delivery?.balanceCents).toBe(32_000);
});
