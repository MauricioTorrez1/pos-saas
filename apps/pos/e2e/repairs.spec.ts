import { test as base, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, readMainPid, recordStartupOptions, removeTemporaryUserData, signInWindow, testSalePaths } from './register-harness.ts';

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
