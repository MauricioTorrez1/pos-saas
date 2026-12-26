import { expect, test } from '@playwright/test';
import { DROPPED_PRODUCT_ID } from './fake-alerts.ts';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner checks for alerts, reads why one fired and reviews it once', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Alertas' }).click();
  await expect(page.getByText('Sin alertas por ahora')).toBeVisible();

  await page.getByRole('button', { name: 'Revisar ahora' }).click();
  await expect(page.getByText('Revisamos todo de nuevo: hay 2 alertas nuevas.')).toBeVisible();
  const rows = page.getByTestId('alert-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Devoluciones fuera de lo normal');
  await expect(rows.first()).toContainText('En las 8 semanas anteriores registró 1');

  await page.getByRole('link', { name: 'Ana registró 4 devoluciones en 7 días' }).click();
  await expect(page.getByRole('heading', { name: 'Ana registró 4 devoluciones en 7 días' })).toBeVisible();
  await expect(page.getByTestId('alert-item')).toContainText('Devolución de la venta folio 31');
  await expect(page.getByTestId('alert-item')).toContainText('$250.00');
  await page.getByLabel('Nota (opcional)').fill('Hablé con Ana: eran cambios de talla');
  await page.getByRole('button', { name: 'Marcar como revisada' }).click();
  await expect(page.getByText('Alerta marcada como revisada.')).toBeVisible();
  await expect(page.getByTestId('alert-resolution')).toContainText('eran cambios de talla');
  await expect(page.getByRole('button', { name: 'Descartar' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Volver a las alertas' }).click();
  await page.getByRole('link', { name: 'Por revisar' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Bajada fuerte de precio');
  await rows.first().getByRole('link').click();
  await expect(page.getByRole('link', { name: 'Martillo: de $100.00 a $10.00' })).toHaveAttribute('href', `/catalog/${DROPPED_PRODUCT_ID}`);
  await page.getByRole('button', { name: 'Descartar' }).click();
  await expect(page.getByText('Alerta descartada.')).toBeVisible();
});

test('the owner changes the thresholds and the e-mail switch', async ({ page }) => {
  await signIn(page);
  await page.goto('/alerts/settings');
  await expect(page.getByLabel('Faltante mínimo por corte ($)')).toHaveValue('50');
  await page.getByLabel('Alertas nuevas por día, como máximo').fill('5');
  await page.getByLabel('Mandarme las alertas nuevas por correo').uncheck();
  await page.getByRole('button', { name: 'Guardar umbrales' }).click();
  await expect(page.getByText('Umbrales guardados.')).toBeVisible();
  await expect(page.getByLabel('Alertas nuevas por día, como máximo')).toHaveValue('5');
  await expect(page.getByLabel('Mandarme las alertas nuevas por correo')).not.toBeChecked();
});

test('a manager cannot open the alerts', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Alertas' })).toHaveCount(0);
  await page.goto('/alerts');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
});
