/**
 * What the panel does with a signed-in user, whatever the second factor: the home page, the business and role from
 * the core, and the role-gated routes. The sign-in pages themselves are in supabase-login.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('a visitor sees the home page and is sent there from a protected route', async ({ page }) => {
  await page.goto('/dashboard');

  await expect(page).toHaveURL(/\/\?error=login_required$/);
  await expect(page.getByRole('heading', { name: 'Tu tienda, a la vista' })).toBeVisible();
  await expect(page.getByText('Inicia sesión para entrar al panel.')).toBeVisible();
});

test('the owner signs in and sees the business, the role, and the core answer', async ({ page }) => {
  await signIn(page);

  await expect(page.getByTestId('tenant')).toHaveText('0192f3a4…4a60');
  await expect(page.getByTestId('role')).toHaveText('Dueño');
  await expect(page.getByText('Conectado')).toBeVisible();
});

/**
 * Makes Next's router prefetches fail before they reach the panel.
 *
 * The dashboard links to role-gated routes, and Next prefetches them in the background once the page is shown.
 * The proxy asks the core about each one, and a 401 clears the session cookie. A prefetch that lands after a test
 * switches the fake core to 401 would sign the browser out before the reload the test is about.
 */
async function blockRouterPrefetches(page: Page): Promise<void> {
  await page.route('**/*', (route) =>
    route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback(),
  );
}

test('a token the core rejects offers to sign in again', async ({ page }) => {
  await blockRouterPrefetches(page);
  await signIn(page);
  await expect(page.getByText('Conectado')).toBeVisible();
  await control(page, { coreStatus: 401 });

  await page.reload();

  await expect(page.getByText('Sesión no válida')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Iniciar sesión de nuevo' })).toBeVisible();
});

test('a role the route does not allow sees the no-permission page', async ({ page }) => {
  await control(page, { persona: 'cashier' });
  await signIn(page);

  await page.goto('/catalog');

  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});

test('a user with a business but no role is told so', async ({ page }) => {
  await control(page, { persona: 'norole' });
  await signIn(page);

  await expect(page.getByText('Sin rol asignado')).toBeVisible();
  await expect(page.getByText('Conectado')).toBeVisible();
});

test('the role comes from the core on every request, so a change applies without signing in again', async ({ page }) => {
  await signIn(page);
  await page.goto('/catalog');
  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toHaveCount(0);

  await control(page, { persona: 'cashier' });
  await page.goto('/catalog');

  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});

test('the manager is allowed on the catalog route', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);

  const response = await page.goto('/catalog');

  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
});

test('the owner is allowed on the catalog route', async ({ page }) => {
  await signIn(page);

  const response = await page.goto('/catalog');

  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
});
