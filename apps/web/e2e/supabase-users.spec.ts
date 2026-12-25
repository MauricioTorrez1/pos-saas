/**
 * The people screen of the owner (AUTH-05): invite and deactivate, against the fake core of `fake-users.ts`. These run
 * in the `supabase` project of playwright.config.ts.
 */
import { expect, test, type Page } from '@playwright/test';

const FAKE_URL = 'http://127.0.0.1:4017';
const EMAIL = 'duena@example.com';
const PASSWORD = 'Correcta-Contrasena-1!';
const CODE = '123456';

interface UsersStats {
  invitations: number;
  lastInvitationKeys: string[];
}

async function control(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.request.post(`${FAKE_URL}/__control`, { data: patch });
}

async function usersStats(page: Page): Promise<UsersStats> {
  return ((await (await page.request.get(`${FAKE_URL}/__stats`)).json()) as { users: UsersStats }).users;
}

async function signInAsOwner(page: Page): Promise<void> {
  await page.goto('/auth/sign-in');
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/auth\/mfa$/);
  await page.locator('input[name="code"]').fill(CODE);
  await page.getByRole('button', { name: 'Verificar' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function invite(page: Page, email: string, name: string, role: string): Promise<void> {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Nombre').fill(name);
  await page.getByLabel('Rol', { exact: true }).selectOption(role);
  await page.getByRole('button', { name: 'Mandar invitación' }).click();
}

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  await control(page, { supabaseFactor: true });
  // The fix of #169: no background prefetches, so the order of requests stays fixed.
  await page.route('**/*', (route) =>
    route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback(),
  );
});

test('the owner invites a person, who shows up in the list without a business in the request', async ({ page }) => {
  await signInAsOwner(page);
  await page.getByRole('link', { name: 'Personas' }).click();
  await expect(page).toHaveURL(/\/users$/);
  const table = page.getByRole('table', { name: 'Personas del negocio' });
  await expect(table.getByRole('row', { name: /Dueña de prueba \(tú\)/ })).toBeVisible();
  // Nobody deactivates themself.
  await expect(table.getByRole('row', { name: /Dueña de prueba/ }).getByRole('button')).toHaveCount(0);

  await invite(page, 'Ana@Example.com', 'Ana López', 'manager');

  await expect(page.locator('.notice')).toContainText('mandamos la invitación a ana@example.com');
  await expect(table.getByRole('row', { name: /Ana López Encargado/ })).toBeVisible();
  await expect(page.getByLabel('Correo')).toHaveValue('');
  const stats = await usersStats(page);
  expect(stats.invitations).toBe(1);
  expect(stats.lastInvitationKeys).toEqual(['displayName', 'email', 'role']);
});

test('an address that already has an account keeps the form filled', async ({ page }) => {
  await signInAsOwner(page);
  await page.goto('/users');

  await invite(page, 'ya-existe@example.com', 'Repetida', 'cashier');

  await expect(page.locator('.notice')).toContainText('ya tiene una cuenta');
  await expect(page.getByLabel('Correo')).toHaveValue('ya-existe@example.com');
  expect((await usersStats(page)).invitations).toBe(0);
});

test('the owner deactivates a person after confirming', async ({ page }) => {
  await signInAsOwner(page);
  await page.goto('/users');
  const row = page.getByRole('table', { name: 'Personas del negocio' }).getByRole('row', { name: /Cajero de prueba/ });

  page.once('dialog', (dialog) => void dialog.accept());
  await row.getByRole('button', { name: 'Dar de baja' }).click();

  await expect(row).toContainText('Dada de baja');
  await expect(row.getByRole('button')).toHaveCount(0);
});

test('a manager cannot open the people screen', async ({ page }) => {
  await control(page, { reset: true });
  await control(page, { persona: 'manager' });
  await page.goto('/auth/sign-in');
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('link', { name: 'Personas' })).toHaveCount(0);

  await page.goto('/users');

  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});
