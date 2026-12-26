import { expect, test } from '@playwright/test';
import { TRANSFER_ID } from './fake-branches.ts';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner adds a branch, renames it and reads stock, summary and transfers by branch (F4-05, F4-06)', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Sucursales' }).click();
  const rows = page.getByTestId('branch-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('MATRIZ · Principal');
  await expect(rows.first()).toContainText('Caja 1 (T1)');

  const form = page.getByRole('form', { name: 'Nueva sucursal' });
  await form.getByLabel(/Clave/u).fill('norte');
  await form.getByLabel('Nombre').fill('Otra norte');
  await form.getByRole('button', { name: 'Dar de alta' }).click();
  await expect(page.getByText('Ya hay una sucursal con esa clave. Usa otra.')).toBeVisible();

  await form.getByLabel(/Clave/u).fill('sur');
  await form.getByLabel('Nombre').fill('Sucursal sur');
  await form.getByRole('button', { name: 'Dar de alta' }).click();
  await expect(page.getByText('Sucursal SUR dada de alta.')).toBeVisible();
  await expect(rows).toHaveCount(3);

  await page.getByLabel('Nuevo nombre de SUR').fill('Sucursal sur poniente');
  await rows.nth(2).getByRole('button', { name: 'Cambiar nombre' }).click();
  await expect(page.getByText('Nombre guardado.')).toBeVisible();
  await expect(rows.nth(2)).toContainText('Sucursal sur poniente');

  const newRegister = page.getByRole('form', { name: 'Nueva caja en SUR' });
  await newRegister.getByLabel(/Clave de la caja nueva/u).fill('t1');
  await newRegister.getByLabel(/Nombre de la caja nueva/u).fill('Caja sur');
  await newRegister.getByRole('button', { name: 'Generar código de alta' }).click();
  await expect(newRegister).toContainText('Ya hay una caja con esa clave. Usa otra.');
  await newRegister.getByLabel(/Clave de la caja nueva/u).fill('s1');
  await newRegister.getByLabel(/Nombre de la caja nueva/u).fill('Caja sur');
  await newRegister.getByRole('button', { name: 'Generar código de alta' }).click();
  await expect(newRegister).toContainText('ALTA-7Q2K-9XW4');
  expect(page.url()).not.toContain('ALTA');

  await page.getByRole('navigation', { name: 'Sucursales' }).getByRole('link', { name: 'Existencias' }).click();
  const stock = page.getByRole('table', { name: 'Existencias por sucursal' });
  await expect(stock.getByRole('row', { name: /Cemento gris 50 kg/u })).toContainText('15 pza4 pza0 pza2 pza21 pza');

  await page.getByRole('navigation', { name: 'Sucursales' }).getByRole('link', { name: 'Resumen' }).click();
  await expect(page.getByTestId('summary-row').first()).toContainText('$1,500.00');
  await expect(page.getByTestId('summary-total')).toContainText('Todo el negocio');
  await expect(page.getByTestId('summary-total')).toContainText('$1,950.50');
  await expect(page.getByTestId('summary-total')).toContainText('-$10.00');

  await page.getByRole('navigation', { name: 'Sucursales' }).getByRole('link', { name: 'Traspasos' }).click();
  await expect(page.getByTestId('transfer-row')).toContainText('Recibido con diferencias');
  await page.getByRole('link', { name: 'En camino' }).click();
  await expect(page.getByText('No hay traspasos en este estado.')).toBeVisible();
  await page.getByRole('link', { name: 'Todos' }).click();
  await page.getByRole('link', { name: 'Sucursal principal → Sucursal norte' }).click();
  await expect(page).toHaveURL(new RegExp(`/branches/transfers/${TRANSFER_ID}$`));
  await expect(page.getByTestId('transfer-line')).toContainText('5 pza4 pza');
  await expect(page.getByText('Nota al recibir: Llegó un bulto roto')).toBeVisible();
});

test('the manager reads the branches but cannot add one, and a cashier does not get in', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await page.getByRole('link', { name: 'Sucursales' }).click();
  await expect(page.getByTestId('branch-row')).toHaveCount(2);
  await expect(page.getByRole('form', { name: 'Nueva sucursal' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cambiar nombre' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Nueva caja en NORTE' })).toBeVisible();

  await control(page, { persona: 'cashier' });
  await page.goto('/branches');
  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});
