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

test('the owner sees the combos within their stored margin and the ones that still lack a cost', async ({ page }) => {
  await signIn(page);
  await page.goto('/analytics?tab=combos');

  const combo = page.getByTestId('combo-row');
  await expect(combo).toHaveCount(1);
  await expect(combo.first()).toContainText('Taladro percutor 1/2 + Cable calibre 12');
  await expect(combo.first()).toContainText('Se compraron juntos en 10 tickets (2.5 % de tus 400 tickets).');
  await expect(combo.first()).toContainText('el 75.0 % también llevó');
  await expect(combo.first()).toContainText('5.0 veces más');
  await expect(combo.first()).toContainText('$515.00');
  await expect(combo.first()).toContainText('30.09 %');
  await expect(combo.first()).toContainText('$423.53');
  await expect(combo.first()).toContainText('$91.47 (17.76 %)');
  await expect(page.getByTestId('combos-unknown-cost')).toContainText('1 combo no se puede sugerir');
  await page.getByText('Ver los combos sin costo (1)').click();
  await expect(page.getByTestId('combo-unknown-cost')).toContainText('Pegamento blanco 1 L + Cable calibre 12');

  // Raising the minimum above the combo's margin hides it, and the margin stays stored.
  const margin = page.getByLabel('Margen mínimo (%)');
  await expect(margin).toHaveValue('15');
  await margin.fill('35');
  await page.getByRole('button', { name: 'Guardar margen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Margen mínimo guardado: 35 %.' })).toBeVisible();
  await expect(page.getByTestId('combo-row')).toHaveCount(0);
  await expect(page.getByTestId('combos-below-margin')).toContainText('1 par se vende junto');
  await page.reload();
  await expect(page.getByLabel('Margen mínimo (%)')).toHaveValue('35');

  await page.getByLabel('Margen mínimo (%)').fill('95');
  await page.getByRole('button', { name: 'Guardar margen' }).click();
  await expect(page.getByTestId('margin-form').getByRole('alert')).toContainText('entre 0 y 90');
});

test('the owner sees whether the forecasts, the combos and the promotions worked', async ({ page }) => {
  await control(page, { analytics: 'ready' });
  await signIn(page);
  await page.goto('/analytics?tab=outcomes');

  const forecast = page.getByTestId('outcomes-forecast');
  await expect(forecast).toContainText('Acierto total: 70.0 %');
  await expect(forecast).toContainText('Mejorando');
  await expect(page.getByTestId('outcomes-forecast-row')).toHaveCount(2);
  await expect(page.getByTestId('outcomes-forecast-row').last()).toContainText('80.0 %');

  const combos = page.getByTestId('outcomes-combos');
  await expect(combos).toContainText('Se sostuvo: 1');
  await expect(page.getByTestId('outcomes-combo-row')).toContainText('Taladro percutor 1/2 + Pegamento blanco 1 L');

  // Before the sales say which promotion priced them, the screen says so instead of guessing.
  await expect(page.getByTestId('outcomes-promotions-empty')).toContainText('qué promoción se aplicó');
});

test('a business without a forecast yet and an analytics service older than F5-09 see empty states', async ({ page }) => {
  await signIn(page);
  await page.goto('/analytics?tab=outcomes');
  await expect(page.getByTestId('outcomes-forecast-empty')).toContainText('Aún no hay resultados');
  await expect(page.getByTestId('outcomes-combos-empty')).toBeVisible();

  await control(page, { analytics: 'old_service' });
  await page.reload();
  for (const part of ['forecast', 'combos', 'promotions']) {
    await expect(page.getByTestId(`outcomes-${part}-empty`)).toContainText('falta desplegar su versión nueva');
  }
  await expect(page.locator('.notice--danger')).toHaveCount(0);
});
