import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner writes the pending entries, reads one and reverses it once', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Contabilidad' }).click();
  await expect(page.getByText('Sin pólizas en este periodo')).toBeVisible();

  await page.getByRole('button', { name: 'Generar pendientes' }).click();
  await expect(page.getByText('Se escribió 1 póliza.')).toBeVisible();
  const rows = page.getByTestId('entry-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Corte de caja');
  await expect(rows.first()).toContainText('$1,160.00');

  await page.getByRole('link', { name: 'Corte de caja' }).click();
  await expect(page.getByTestId('entry-line')).toHaveCount(3);
  await expect(page.getByTestId('entry-debits')).toHaveText('$1,160.00');
  await page.getByLabel('Motivo de la reversa').fill('Se cerró el corte dos veces');
  await page.getByRole('button', { name: 'Reversar póliza' }).click();
  await expect(page.getByText('Póliza de reversa registrada.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reversar póliza' })).toHaveCount(0);
  await page.getByRole('link', { name: 'póliza original' }).click();
  await expect(page.getByText('Esta póliza ya se reversó')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reversar póliza' })).toHaveCount(0);
});

test('the owner types an entry, and an unbalanced one comes back with the reason', async ({ page }) => {
  await signIn(page);
  await page.goto('/accounting/entries/new');
  await page.getByLabel('Concepto', { exact: true }).fill('Renta de diciembre');
  await page.getByLabel('Cuenta del renglón 1').selectOption({ label: '601.84 Otros gastos generales' });
  await page.getByLabel('Cargo del renglón 1').fill('5000');
  await page.getByLabel('Cuenta del renglón 2').selectOption({ label: '101.01 Caja y efectivo' });
  await page.getByLabel('Abono del renglón 2').fill('4000');
  await page.getByRole('button', { name: 'Guardar póliza' }).click();
  await expect(page.getByText('No cuadra: los cargos suman $5,000.00 y los abonos $4,000.00.')).toBeVisible();

  await page.getByLabel('Concepto', { exact: true }).fill('Renta de diciembre');
  await page.getByLabel('Cuenta del renglón 1').selectOption({ label: '601.84 Otros gastos generales' });
  await page.getByLabel('Cargo del renglón 1').fill('5000');
  await page.getByLabel('Cuenta del renglón 2').selectOption({ label: '101.01 Caja y efectivo' });
  await page.getByLabel('Abono del renglón 2').fill('5000');
  await page.getByRole('button', { name: 'Guardar póliza' }).click();
  await expect(page.getByText('Póliza registrada.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Póliza 1: Renta de diciembre' })).toBeVisible();

  await page.getByRole('link', { name: 'Balanza' }).click();
  await expect(page.getByTestId('balance-debits')).toHaveText('$5,000.00');
  await expect(page.getByTestId('balance-credits')).toHaveText('$5,000.00');
  await page.getByRole('link', { name: 'Estado de resultados' }).click();
  await expect(page.getByTestId('profit-before-tax')).toContainText('-$5,000.00');
});

test('the reports and the files for the accountant, which need the RFC for the SAT XML', async ({ page }) => {
  await signIn(page);
  await page.goto('/accounting');
  await page.getByRole('button', { name: 'Generar pendientes' }).click();
  await page.getByRole('link', { name: 'IVA' }).click();
  await expect(page.getByTestId('vat-base').first()).toContainText('$1,000.00');
  await expect(page.getByTestId('vat-collected')).toHaveText('$160.00');

  await page.getByRole('link', { name: 'Exportar' }).click();
  await expect(page.getByText('Guarda primero el RFC')).toBeVisible();
  const csv = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Pólizas (CSV)' }).click();
  expect((await csv).suggestedFilename()).toMatch(/^entries_\d{4}-\d{2}-01\.csv$/);

  await page.getByRole('textbox', { name: 'RFC' }).fill('ABCDEFGHIJKL');
  await page.getByRole('button', { name: 'Guardar RFC' }).click();
  await expect(page.getByText('El sistema no aceptó los datos.')).toBeVisible();
  await page.getByRole('textbox', { name: 'RFC' }).fill('TLH010101AB1');
  await page.getByRole('button', { name: 'Guardar RFC' }).click();
  await expect(page.getByText('RFC guardado.')).toBeVisible();
  await page.getByLabel('Mes', { exact: true }).fill('2026-11');
  await page.getByRole('button', { name: 'Elegir mes' }).click();
  const xml = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Catálogo de cuentas (XML)' }).click();
  expect((await xml).suggestedFilename()).toBe('TLH010101AB1202611CT.xml');
});

test('a manager cannot open the accounting', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Contabilidad' })).toHaveCount(0);
  await page.goto('/accounting');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
});
