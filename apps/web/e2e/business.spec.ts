import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner turns the restaurant on, lays out the tables and a station, and reads the sales with a prescription (F4-19, F4-21)', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Módulos' }).click();
  const rows = page.getByTestId('module-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Apagado');
  await page.getByRole('button', { name: 'Encender Restaurante' }).click();
  await expect(page.getByText('Guardado. Las cajas lo reciben en su siguiente sincronización.')).toBeVisible();
  await expect(rows.first()).toContainText('Encendido');

  await page.getByRole('navigation', { name: 'Módulos' }).getByRole('link', { name: 'Mesas' }).click();
  const newTable = page.getByRole('form', { name: 'Nueva mesa' });
  await newTable.getByLabel('Nombre de la mesa').fill('1');
  await newTable.getByLabel('Área (opcional)').fill('Terraza');
  await newTable.getByRole('button', { name: 'Agregar mesa' }).click();
  await expect(page.getByTestId('table-row')).toHaveCount(1);
  await expect(page.getByRole('gridcell', { name: 'Mesa 1' })).toBeVisible();

  // The next table lands on the next free cell; the same name is refused.
  await newTable.getByLabel('Nombre de la mesa').fill('1');
  await newTable.getByRole('button', { name: 'Agregar mesa' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Revisa los datos' })).toContainText('no puede haber dos mesas con el mismo nombre');
  await newTable.getByLabel('Nombre de la mesa').fill('2');
  await newTable.getByRole('button', { name: 'Agregar mesa' }).click();
  await expect(page.getByTestId('table-row')).toHaveCount(2);

  await page.getByRole('form', { name: 'Mesa 2' }).getByRole('button', { name: 'Quitar del mapa' }).click();
  await expect(page.getByTestId('table-row')).toHaveCount(1);

  const newStation = page.getByRole('form', { name: 'Nueva estación' });
  await newStation.getByLabel('Nombre de la estación').fill('Barra');
  await newStation.getByRole('button', { name: 'Agregar estación' }).click();
  await expect(page.getByTestId('station-row')).toContainText('0 productos asignados.');

  await page.getByRole('navigation', { name: 'Módulos' }).getByRole('link', { name: 'Ventas con receta' }).click();
  await page.getByLabel('Desde').fill('2027-01-01');
  await page.getByLabel('Hasta').fill('2027-01-31');
  await page.getByRole('button', { name: 'Ver' }).click();
  const sale = page.getByTestId('controlled-sale');
  await expect(sale).toContainText('Amoxicilina 500 mg');
  await expect(sale).toContainText('1234567');
  await expect(sale).toContainText('Sí');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Descargar CSV' }).click();
  expect((await download).suggestedFilename()).toBe('ventas-con-receta-2027-01-01-a-2027-01-31.csv');
});

test('the manager does not get into the modules', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Módulos' })).toHaveCount(0);
  await page.goto('/business/controlled-sales');
  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});
