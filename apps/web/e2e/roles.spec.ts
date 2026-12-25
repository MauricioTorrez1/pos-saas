/**
 * The roles screen of the owner (F4-07, ADR 0142): copy a template into a custom role, see owner-only permissions
 * locked, give the role to a person, and be stopped from removing it while it is in use. Against `fake-users.ts`; the
 * real guardrails are covered by StaffRoleTest in the core.
 */
import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  await page.route('**/*', (route) =>
    route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback(),
  );
  await signIn(page);
});

test('the owner copies the cashier into a weekend role and gives it to a person', async ({ page }) => {
  await page.goto('/users/roles');
  await expect(page.getByRole('heading', { name: 'Roles', exact: true })).toBeVisible();
  const templates = page.getByRole('table', { name: 'Roles de siempre' });
  await expect(templates.getByRole('row', { name: /Dueño/ }).getByRole('link')).toHaveCount(0);

  await templates.getByRole('row', { name: /Cajero/ }).getByRole('link', { name: 'Copiar' }).click();
  await expect(page).toHaveURL(/\/users\/roles\/new\?from=cashier$/);
  await expect(page.getByLabel('Ver productos, sus códigos y sus precios')).toBeChecked();
  // Owner-only permissions are listed so the owner sees why, but they cannot be ticked.
  await expect(page.getByLabel(/Crear, cambiar y borrar roles personalizados/)).toBeDisabled();
  await expect(page.getByLabel(/Crear, cambiar y quitar promociones/)).toBeDisabled();

  await page.getByLabel('Nombre del rol').fill('Cajero de fin de semana');
  await page.getByLabel(/Ver los reportes de ventas/).check();
  await page.getByRole('button', { name: 'Crear rol' }).click();

  await expect(page).toHaveURL(/\/users\/roles$/);
  const custom = page.getByRole('table', { name: 'Roles de tu negocio' });
  await expect(custom.getByRole('row', { name: /Cajero de fin de semana/ })).toContainText('4 permisos');

  await page.goto('/users');
  // Wait for the Server Action to answer before leaving, so the assignment is saved.
  const saved = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/users'));
  await page.getByLabel('Rol de Cajero de prueba').selectOption({ label: 'Cajero de fin de semana' });
  await saved;
  await page.goto('/users/roles');
  await expect(custom.getByRole('row', { name: /Cajero de fin de semana/ })).toContainText('1 persona');

  page.once('dialog', (dialog) => void dialog.accept());
  await custom.getByRole('row', { name: /Cajero de fin de semana/ }).getByRole('button', { name: 'Borrar' }).click();
  await expect(page.getByText('Hay personas con este rol. Dales otro rol antes de borrarlo.')).toBeVisible();
});
