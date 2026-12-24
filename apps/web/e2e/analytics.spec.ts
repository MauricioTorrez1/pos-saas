import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  await control(page, { analyticsCatalog: true });
});

test('with four weeks of history the owner sees baselines, missing costs and no slow movers yet', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Análisis' }).click();
  await expect(page.getByRole('heading', { name: 'Análisis', level: 1 })).toBeVisible();

  const health = page.getByTestId('model-health');
  await expect(health.getByText('Historia insuficiente')).toBeVisible();
  await expect(health.getByText('de 12 necesarias')).toBeVisible();
  await expect(health.getByRole('row', { name: /Venta pareja/ })).toContainText('Promedio de 4 semanas');
  await expect(health.getByRole('row', { name: /Venta pareja/ })).toContainText('Sin medir');

  // Forecast: named from the catalog, the busiest first, searchable without accents.
  const rows = page.getByTestId('forecast-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Cable calibre 12');
  await expect(rows.first()).toContainText('49.000 m');
  await page.getByRole('searchbox', { name: 'Buscar producto en el pronóstico' }).fill('PEGAMENTO');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Pegamento blanco 1 L');

  // ABC by profit leaves the product without cost unclassified and offers the view by revenue.
  await page.getByRole('link', { name: 'ABC', exact: true }).click();
  await expect(page.getByTestId('missing-costs')).toContainText('33.6 %');
  await expect(page.getByRole('row', { name: /Pegamento blanco/ })).toContainText('Sin clase');
  await page.getByRole('link', { name: 'Ver la clasificación por venta' }).click();
  await expect(page.getByRole('link', { name: 'Por venta', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('row', { name: /Pegamento blanco/ })).toContainText('$7,056.00');

  await page.getByRole('link', { name: 'Lento movimiento' }).click();
  await expect(page.getByTestId('no-slow-movers')).toContainText('1174 productos');
});

test('with a longer history the owner sees the champion and the explained slow movers', async ({ page }) => {
  await control(page, { analytics: 'ready' });
  await signIn(page);
  await page.goto('/analytics?tab=slow');

  const health = page.getByTestId('model-health');
  await expect(health.getByText('Con historia suficiente')).toBeVisible();
  const smooth = health.getByRole('row', { name: /Venta pareja/ });
  await expect(smooth).toContainText('Modelo de aprendizaje');
  await expect(smooth).toContainText('42.1 %');
  await expect(smooth).toContainText('31.0 %');

  const slow = page.getByTestId('slow-row');
  await expect(slow).toHaveCount(1);
  await expect(slow.first()).toContainText('Taladro percutor 1/2');
  await expect(slow.first()).toContainText('$2,500.00');
  await expect(slow.first()).toContainText('112 días sin venderse');
  await expect(slow.first()).toContainText('Prueba ponerlo en oferta.');
});

test('a business never trained gets an empty state, not an error', async ({ page }) => {
  await control(page, { analytics: 'untrained' });
  await signIn(page);
  await page.goto('/analytics');

  await expect(page.getByTestId('analytics-empty').first()).toContainText('todavía no tiene un pronóstico');
  // Only once, in the place of the health card, and never as an alert (Next's route announcer is not ours).
  await expect(page.getByTestId('analytics-empty')).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
});

test('a manager cannot open the analysis', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Análisis' })).toHaveCount(0);
  await page.goto('/analytics');
  await expect(page.getByRole('heading', { name: 'Análisis', level: 1 })).toHaveCount(0);
});
