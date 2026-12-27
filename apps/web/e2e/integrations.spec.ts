import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner creates an API key, sees it only once and revokes it (F4-10)', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Integraciones' }).click();
  await expect(page.getByRole('heading', { name: 'Llaves de la API' })).toBeVisible();

  const form = page.getByRole('form', { name: 'Nueva llave' });
  await form.getByLabel('Nombre de la llave').fill('Tienda en línea');
  await form.getByRole('button', { name: 'Crear llave' }).click();
  await expect(form.getByRole('alert')).toContainText('elige al menos un permiso');

  // React resets the form after each submission, so the name is typed again.
  await form.getByLabel('Nombre de la llave').fill('Tienda en línea');
  await form.getByLabel(/Catálogo y precios/u).check();
  await form.getByLabel(/Ventas/u).check();
  await form.getByRole('button', { name: 'Crear llave' }).click();
  const secret = form.getByTestId('one-time-secret');
  await expect(secret).toContainText('posk_');
  expect(page.url()).not.toContain('posk_');

  await page.reload();
  await expect(page.getByTestId('one-time-secret')).toHaveCount(0);
  const rows = page.getByTestId('api-key-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Tienda en línea');
  await expect(rows.first()).toContainText('Catálogo y precios · Ventas');
  await expect(rows.first()).toContainText('Último uso nunca');

  await rows.first().getByRole('button', { name: 'Revocar Tienda en línea' }).click();
  await expect(page.getByText('Llave revocada.')).toBeVisible();
  await expect(rows.first()).toContainText('Revocada');
  await expect(rows.first().getByRole('button', { name: /Revocar/u })).toHaveCount(0);
});

test('the owner registers a webhook, sends a test event, reads the delivery log and turns it off (F4-11)', async ({ page }) => {
  await signIn(page);
  await page.goto('/integrations/webhooks');

  const form = page.getByRole('form', { name: 'Nuevo webhook' });
  await form.getByLabel('Dirección (https)').fill('https://tienda.example/hooks/falla');
  await form.getByLabel(/Venta cobrada/u).check();
  await form.getByRole('button', { name: 'Guardar webhook' }).click();
  await expect(form.getByTestId('one-time-secret')).toContainText('whsec_');

  await page.reload();
  const rows = page.getByTestId('webhook-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Encendido');
  await expect(rows.first()).toContainText('Venta cobrada');
  await rows.first().getByRole('link', { name: 'Ver entregas y cambiar' }).click();

  await expect(page.getByText('Todavía no se ha enviado nada.')).toBeVisible();
  await page.getByRole('button', { name: 'Enviar evento de prueba' }).click();
  await expect(page.getByText('El evento de prueba no llegó.')).toBeVisible();
  const deliveries = page.getByTestId('delivery-row');
  await expect(deliveries).toHaveCount(1);
  await expect(deliveries.first()).toContainText('Evento de prueba');
  await expect(deliveries.first()).toContainText('Reintentará: el servidor respondió 500');

  const settings = page.getByRole('form', { name: 'Ajustes del webhook' });
  await settings.getByLabel('Dirección (https)').fill('https://tienda.example/hooks');
  await settings.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados.')).toBeVisible();
  await page.getByRole('button', { name: 'Enviar evento de prueba' }).click();
  await expect(page.getByText('El evento de prueba llegó.')).toBeVisible();
  await expect(deliveries.first()).toContainText('Entregado (204)');

  const rotate = page.getByRole('form', { name: 'Nuevo secreto' });
  await rotate.getByRole('button', { name: 'Generar un secreto nuevo' }).click();
  await expect(rotate.getByTestId('one-time-secret')).toContainText('whsec_');

  await settings.getByLabel('Encendido').uncheck();
  await settings.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados.')).toBeVisible();
  await page.goto('/integrations/webhooks');
  await expect(rows.first()).toContainText('Apagado');
});

test('a manager cannot open the integrations', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Integraciones' })).toHaveCount(0);
  await page.goto('/integrations');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
  await page.goto('/integrations/webhooks');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
});
