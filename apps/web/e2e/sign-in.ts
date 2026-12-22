import { expect, type Page } from '@playwright/test';
import { TEST_EMAIL, TEST_PASSWORD, VALID_TOTP_CODE } from './fake-supabase.ts';

/** Address of `fake-services.ts`. */
export const FAKE_URL = 'http://127.0.0.1:4017';

/**
 * Steers the fake services (persona, token lifetimes, seeded products, reset).
 *
 * @param page - Page whose request context sends the call.
 * @param patch - Fields of the control of `fake-services.ts`.
 */
export async function control(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.request.post(`${FAKE_URL}/__control`, { data: patch });
}

/**
 * Signs in through the panel's own Supabase pages with a verified TOTP factor, so every persona reaches the
 * dashboard (an owner needs `aal2`). Set the persona with {@link control} before calling it.
 *
 * @param page - Page to sign in with.
 */
export async function signIn(page: Page): Promise<void> {
  await control(page, { supabaseFactor: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Iniciar sesión' }).click();
  await page.locator('input[name="email"]').fill(TEST_EMAIL);
  await page.locator('input[name="password"]').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/auth\/mfa$/);
  await page.locator('input[name="code"]').fill(VALID_TOTP_CODE);
  await page.getByRole('button', { name: 'Verificar' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
