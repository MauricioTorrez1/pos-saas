import { expect, test } from '@playwright/test';
import { OVER_PLAN_REGISTER } from './fake-branches.ts';
import { TAKEN_SLUG } from './fake-onboarding.ts';
import { control, FAKE_URL, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('a visitor creates a business from the sign-in page, and a taken address asks for another (F4-01)', async ({ page }) => {
  await page.goto('/auth/sign-in');
  await page.getByRole('link', { name: 'Crea tu negocio' }).click();
  await expect(page.getByRole('heading', { name: 'Crea tu negocio' })).toBeVisible();

  const form = page.getByRole('form', { name: 'Crear negocio' });
  await form.getByLabel('Tu nombre').fill('Mauricio Torres');
  await form.getByLabel('Tu correo').fill('dueno@example.com');
  await form.getByLabel('Nombre del negocio').fill('Tlapalería Torres');
  await expect(form.getByLabel('Dirección corta')).toHaveValue('tlapaleria-torres');
  await form.getByRole('radio', { name: /Ferretería o tlapalería/u }).check();

  await form.getByLabel('Dirección corta').fill(TAKEN_SLUG);
  await form.getByRole('button', { name: 'Crear mi negocio' }).click();
  await expect(page.locator('.notice--danger')).toContainText('Otro negocio ya usa esa dirección');

  await form.getByLabel('Dirección corta').fill('tlapaleria-torres');
  await form.getByRole('button', { name: 'Crear mi negocio' }).click();
  const created = page.getByRole('status', { name: 'Negocio creado' });
  await expect(created).toContainText('dueno@example.com');
  await expect(created).toContainText('app de autenticación');

  const stats = await (await page.request.get(`${FAKE_URL}/__stats`)).json();
  expect(stats.onboarding.signups).toBe(1);
});

test('the owner runs the setup wizard twice without duplicating it and reads the plan (F4-02, F4-03)', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Giro y ajustes' }).click();
  await expect(page.getByRole('heading', { name: 'Giro y ajustes', level: 1 })).toBeVisible();

  const wizard = page.getByRole('form', { name: 'Asistente por giro' });
  await wizard.getByRole('radio', { name: /Heladería o nevería/u }).check();
  await wizard.getByRole('button', { name: 'Configurar mi negocio' }).click();
  await expect(page.getByRole('status')).toContainText('configurado como heladería');
  await expect(page.getByRole('heading', { name: /Así está hoy: Heladería/u })).toBeVisible();
  await expect(page.getByText('Helados, Paletas, Toppings')).toBeVisible();

  await wizard.getByRole('radio', { name: /Ferretería o tlapalería/u }).check();
  await wizard.getByRole('button', { name: 'Aplicar de nuevo' }).click();
  await expect(page.getByRole('heading', { name: /Así está hoy: Ferretería/u })).toBeVisible();
  const stats = await (await page.request.get(`${FAKE_URL}/__stats`)).json();
  expect(stats.onboarding.setupRevision).toBe(2);

  await page.getByRole('navigation', { name: 'Mi negocio' }).getByRole('link', { name: 'Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Plan Interno' })).toBeVisible();
  await expect(page.getByText('Las ventas nunca se detienen por el plan.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Gratis/u })).toContainText('1 sucursal');
});

test('a register over the plan gets a clear message, and only the owner sees the plan (F4-03)', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await page.getByRole('link', { name: 'Sucursales' }).click();
  const newRegister = page.getByRole('form', { name: 'Nueva caja en NORTE' });
  await newRegister.getByLabel(/Clave de la caja nueva/u).fill(OVER_PLAN_REGISTER.toLowerCase());
  await newRegister.getByLabel(/Nombre de la caja nueva/u).fill('Caja extra');
  await newRegister.getByRole('button', { name: 'Generar código de alta' }).click();
  await expect(newRegister).toContainText('Tu plan Gratis permite 1 caja');
  await expect(newRegister).toContainText('Las ventas siguen igual');

  await page.goto('/plan');
  await expect(page.getByRole('heading', { name: 'No tienes permiso para ver esto' })).toBeVisible();
});
