import { expect, test, type Page } from '@playwright/test';
import { REFUSED_NAME } from './fake-promotions.ts';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

/** Fills a 15% rule for the first seeded hammer, without saving it. */
async function fillHammerRule(page: Page, name: string): Promise<void> {
  await page.goto('/promotions/new');
  await page.getByLabel('Nombre').fill(name);
  await page.getByLabel('Descuento (%)').fill('15');
  await page.getByLabel('Buscar productos').fill('Martillo');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Agregar Martillo 0001' }).click();
}

test('the owner creates a promotion, sees its price, pauses, resumes and archives it', async ({ page }) => {
  await control(page, { seed: { count: 2, prefix: 'Martillo', price: '150' } });
  await signIn(page);
  await page.getByRole('link', { name: 'Promociones' }).click();
  await expect(page.getByText('Aún no tienes promociones')).toBeVisible();
  await expect(page.getByTestId('register-version-banner')).toContainText('0.2.44');

  await fillHammerRule(page, 'Martillos al 15%');
  const preview = page.getByTestId('rule-preview');
  await expect(preview).toContainText('$127.50');
  await expect(preview).toContainText('Ahorra $22.50');
  await page.getByRole('button', { name: 'Crear promoción' }).click();

  await expect(page.getByText('Promoción guardada.')).toBeVisible();
  const row = page.getByTestId('rule-row').filter({ hasText: 'Martillos al 15%' });
  await expect(row).toContainText('15% de descuento');
  await expect(row).toContainText('1 producto');
  await expect(row).toContainText('Activa');

  await row.getByRole('button', { name: 'Pausar Martillos al 15%' }).click();
  await expect(row).toContainText('Pausada');
  await page.getByRole('link', { name: 'Activas (0)' }).click();
  await expect(page.getByText('No hay promociones en este estado.')).toBeVisible();
  await page.getByRole('link', { name: 'Pausadas (1)' }).click();
  await row.getByRole('button', { name: 'Reanudar Martillos al 15%' }).click();
  await expect(page.getByText('No hay promociones en este estado.')).toBeVisible();
  await page.getByRole('link', { name: /^Todas/ }).click();
  await expect(row).toContainText('Activa');

  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: 'Archivar Martillos al 15%' }).click();
  await expect(page.getByText('Aún no tienes promociones')).toBeVisible();
});

test('the owner edits a promotion and sees the message of the core next to its field', async ({ page }) => {
  await control(page, { seed: { count: 1, prefix: 'Martillo', price: '150' } });
  await signIn(page);
  await fillHammerRule(page, 'Martillos');
  await page.getByRole('button', { name: 'Crear promoción' }).click();
  await expect(page.getByText('Promoción guardada.')).toBeVisible();

  await page.getByRole('link', { name: 'Editar Martillos' }).click();
  await expect(page.getByRole('heading', { name: 'Martillos' })).toBeVisible();
  await expect(page.getByLabel('Descuento (%)')).toHaveValue('15');
  await page.getByLabel(/Precio especial/).check();
  await page.getByLabel('Precio especial con IVA ($)').fill('99.90');
  await expect(page.getByTestId('rule-preview')).toContainText('$99.90');

  await page.getByLabel('Nombre').fill(REFUSED_NAME);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText(/Escribe un nombre de 1 a 120 letras/)).toBeVisible();

  await page.getByLabel('Nombre').fill('Martillos a $99.90');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByTestId('rule-row')).toContainText('Precio especial de $99.90');
});

test('a manager cannot open the promotions', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Promociones' })).toHaveCount(0);
  await page.goto('/promotions');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
});
