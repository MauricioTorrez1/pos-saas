import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  await control(page, { analyticsCatalog: true });
});

test('the owner approves a suggested combo at a price that keeps the margin', async ({ page }) => {
  await signIn(page);
  await page.goto('/analytics?tab=combos');

  await page.getByTestId('combo-row').getByRole('link', { name: 'Aprobar como promoción' }).click();
  await expect(page.getByRole('heading', { name: 'Aprobar combo', level: 1 })).toBeVisible();
  await expect(page.getByTestId('register-version-banner')).toContainText('0.2.44');
  await expect(page.getByTestId('combo-regular')).toHaveText('$597.40');
  await expect(page.getByTestId('combo-lowest')).toHaveText('$491.30');
  const price = page.getByLabel('Precio del combo con IVA ($)');
  await expect(price).toHaveValue('544.00');

  // Below the margin the core refuses and names the lowest price; nothing is saved.
  await price.fill('400');
  await page.getByRole('button', { name: 'Aprobar y crear la promoción' }).click();
  await expect(page.getByTestId('combo-approval-form').getByRole('alert')).toContainText('$491.30');

  await price.fill('520');
  await page.getByRole('button', { name: 'Aprobar y crear la promoción' }).click();
  await expect(page.getByTestId('combo-notice')).toContainText('el combo ya es una promoción');
  await expect(page.getByTestId('combo-approved')).toContainText('Ya es promoción');
  await expect(page.getByRole('link', { name: 'Aprobar como promoción' })).toHaveCount(0);
});

test('a dismissed combo stops showing for the chosen days', async ({ page }) => {
  await signIn(page);
  await page.goto('/analytics?tab=combos');

  const combo = page.getByTestId('combo-row');
  await combo.getByLabel('Ocultar durante').selectOption('30');
  await combo.getByRole('button', { name: 'Descartar' }).click();

  await expect(page.getByTestId('combo-notice')).toContainText('no volverá a aparecer');
  await expect(page.getByTestId('combo-row')).toHaveCount(0);
  await expect(page.getByTestId('combos-dismissed')).toContainText('1 combo descartado está oculto');
});
