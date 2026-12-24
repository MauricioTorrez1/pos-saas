/**
 * Sign-in of the panel with Supabase Auth (AUTH-04), against the fake of `fake-supabase.ts`. These run in the
 * same panel as the other specs.
 */
import { expect, test, type Page } from '@playwright/test';

const FAKE_URL = 'http://127.0.0.1:4017';
const EMAIL = 'duena@example.com';
const PASSWORD = 'Correcta-Contrasena-1!';
const CODE = '123456';

interface SupabaseStats {
  signIns: number;
  refreshes: number;
  logouts: number;
  recoveries: number;
  passwordUpdates: number;
  verifiedCodes: number;
  enrollments: number;
  lastApikey: string | null;
  lastForwardedFor: string | null;
  refreshTokensAlive: number;
  factors: number;
}

/** The notice of the form; Next also renders an empty route announcer with role alert. */
function notice(page: Page) {
  return page.locator('.notice');
}

async function control(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.request.post(`${FAKE_URL}/__control`, { data: patch });
}

async function stats(page: Page): Promise<SupabaseStats> {
  return ((await (await page.request.get(`${FAKE_URL}/__stats`)).json()) as { supabase: SupabaseStats }).supabase;
}

async function submitCredentials(page: Page, password = PASSWORD): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

async function enterCode(page: Page, code: string, button: string): Promise<void> {
  await page.locator('input[name="code"]').fill(code);
  await page.getByRole('button', { name: button }).click();
}

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  // Next prefetches the role-gated routes of the dashboard in the background; each one goes through the proxy.
  // Blocking them keeps the counters of the fake exact and the order of requests fixed (the fix of #169).
  await page.route('**/*', (route) =>
    route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback(),
  );
});

test('an owner without a factor must add one before entering, and then reaches aal2', async ({ page }) => {
  await submitCredentials(page);

  await expect(page).toHaveURL(/\/auth\/mfa\/enroll$/);
  await expect(page.getByRole('heading', { name: 'Protege tu cuenta' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Código QR/ })).toBeVisible();

  // The dashboard stays closed while the factor is missing.
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/auth\/mfa\/enroll$/);

  await enterCode(page, '000000', 'Activar');
  await expect(notice(page)).toContainText('El código no es correcto');

  await enterCode(page, CODE, 'Activar');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('role')).toHaveText('Dueño');
  await expect(page.getByText('Conectado')).toBeVisible();
  const after = await stats(page);
  expect(after.verifiedCodes).toBe(1);
  // The abandoned enrollment of the reload was removed, so only the verified factor is left.
  expect(after.factors).toBe(1);
});

test('an account with a factor answers the code after the password', async ({ page }) => {
  await control(page, { supabaseFactor: true });
  await submitCredentials(page);

  await expect(page).toHaveURL(/\/auth\/mfa$/);
  await enterCode(page, CODE, 'Verificar');

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText('Conectado')).toBeVisible();
});

test('a cashier without a factor goes straight in', async ({ page }) => {
  await control(page, { persona: 'cashier' });
  await submitCredentials(page);

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('role')).toHaveText('Cajero');
});

test('a wrong password says so without telling whether the account exists', async ({ page }) => {
  await submitCredentials(page, 'Otra-Contrasena-9!');

  await expect(notice(page)).toHaveText('El correo o la contraseña no son correctos.');
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
});

test('an account the token hook refuses is told to talk to the owner', async ({ page }) => {
  await control(page, { persona: 'notenant' });
  await submitCredentials(page);

  await expect(notice(page)).toContainText('no está activa');
});

test('tokens stay in HttpOnly cookies and the visitor IP reaches Supabase with the secret key', async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': '6.6.6.6, 198.51.100.23' } });
  const page = await context.newPage();
  await control(page, { reset: true });
  await control(page, { persona: 'cashier' });
  await submitCredentials(page);
  await expect(page).toHaveURL(/\/dashboard$/);

  const visibleToScripts = await page.evaluate(() => ({
    cookie: document.cookie,
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
  }));
  expect(visibleToScripts).toEqual({ cookie: '', local: '{}', session: '{}' });
  expect((await context.cookies()).every((cookie) => cookie.httpOnly)).toBe(true);
  const after = await stats(page);
  // Only the address the trusted proxy appended, never what the visitor wrote further left.
  expect(after.lastForwardedFor).toBe('198.51.100.23');
  expect(after.lastApikey).toBe('sb_secret_e2e');
  await context.close();
});

test('an access token about to expire is renewed on the server', async ({ page }) => {
  await control(page, { persona: 'cashier', loginTtl: 10 }); // inside the renewal margin
  await submitCredentials(page);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.reload();

  await expect(page.getByText('Conectado')).toBeVisible();
  expect((await stats(page)).refreshes).toBeGreaterThanOrEqual(1);
});

test('signing out revokes the refresh token in Supabase', async ({ page }) => {
  await control(page, { persona: 'cashier' });
  await submitCredentials(page);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  await expect(page.getByRole('link', { name: 'Iniciar sesión' })).toBeVisible();
  const after = await stats(page);
  expect(after.logouts).toBe(1);
  expect(after.refreshTokensAlive).toBe(0);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/error=login_required/);
});

test('a forgotten password is reset from the e-mail link', async ({ page }) => {
  await control(page, { persona: 'cashier' });
  await page.goto('/auth/sign-in');
  await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click();
  // The sign-in page has an e-mail box too: until the reset page replaces it, a fill would land in the old one.
  await expect(page.getByRole('heading', { name: 'Restablecer contraseña' })).toBeVisible();
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(notice(page)).toContainText('Si ese correo tiene una cuenta');
  expect((await stats(page)).recoveries).toBe(1);

  // The link of the e-mail: nothing is spent until the click.
  await page.goto('/auth/confirm?token_hash=recovery-token-hash-0001&type=recovery');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page).toHaveURL(/\/auth\/new-password$/);

  await page.locator('input[name="password"]').fill('corta');
  await page.locator('input[name="confirm"]').fill('corta');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(notice(page)).toContainText('al menos 12 caracteres');

  // A password from a known leak is refused; only five characters of its SHA-1 reached the range API.
  await page.locator('input[name="password"]').fill('Contrasena-Filtrada-1!');
  await page.locator('input[name="confirm"]').fill('Contrasena-Filtrada-1!');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(notice(page)).toContainText('filtraciones conocidas');
  const checked = ((await (await page.request.get(`${FAKE_URL}/__stats`)).json()) as { users: { pwnedPrefixes: string[] } }).users;
  expect(checked.pwnedPrefixes).toHaveLength(1);
  expect(checked.pwnedPrefixes[0]).toMatch(/^[0-9A-F]{5}$/);
  expect((await stats(page)).passwordUpdates).toBe(0);

  await page.locator('input[name="password"]').fill('Nueva-Contrasena-2?');
  await page.locator('input[name="confirm"]').fill('Nueva-Contrasena-2?');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect((await stats(page)).passwordUpdates).toBe(1);
});

test('a reset link of an account with a factor asks for the code before the new password', async ({ page }) => {
  await control(page, { supabaseFactor: true });
  await page.goto('/auth/confirm?token_hash=recovery-token-hash-0001&type=recovery');
  await page.getByRole('button', { name: 'Continuar' }).click();

  await expect(page).toHaveURL(/\/auth\/mfa$/);
  await enterCode(page, CODE, 'Verificar');

  await expect(page).toHaveURL(/\/auth\/new-password$/);
});

test('a used or forged reset link is refused', async ({ page }) => {
  await page.goto('/auth/confirm?token_hash=already-used-token&type=recovery');
  await page.getByRole('button', { name: 'Continuar' }).click();

  await expect(notice(page)).toContainText('ya venció o ya se usó');
});
