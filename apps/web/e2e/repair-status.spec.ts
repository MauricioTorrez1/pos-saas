import { expect, test, type Page } from '@playwright/test';

/** The message of the page; Next adds an empty route announcer with the same role, so it is told apart by its class. */
function refusal(page: Page) {
  return page.locator('.notice--danger');
}

test('a customer opens the status page without signing in and sees the state of the repair and its dates', async ({ page }) => {
  await page.goto('/reparacion?folio=tlaprc100001');
  await expect(page.getByRole('heading', { name: 'Consulta tu reparación' })).toBeVisible();
  await expect(page.getByLabel('Folio de la reparación')).toHaveValue('TLAP-RC1-00001');

  await page.getByLabel('Tu teléfono').fill('+52 55 1234 5678');
  await page.getByRole('button', { name: 'Consultar' }).click();

  const status = page.getByRole('region', { name: 'Estado de tu reparación' });
  await expect(status.getByRole('heading', { name: 'Listo para recoger' })).toBeVisible();
  await expect(status.getByText(/Cotizado · 21 de diciembre de 2026/u)).toBeVisible();
  await expect(status).not.toContainText('5678');
});

test('a wrong phone and an unknown folio get the same message, without saying which was wrong', async ({ page }) => {
  await page.goto('/reparacion');
  await page.getByLabel('Folio de la reparación').fill('TLAP-RC1-00001');
  await page.getByLabel('Tu teléfono').fill('55 0000 0000');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(refusal(page)).toBeVisible();
  const wrongPhone = await refusal(page).textContent();

  await page.getByLabel('Folio de la reparación').fill('TLAP-RC1-00002');
  await page.getByLabel('Tu teléfono').fill('55 1234 5678');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(refusal(page)).toHaveText(wrongPhone ?? 'missing');
  await expect(refusal(page)).toContainText('ese folio y ese teléfono');
});

test('a folio locked by too many attempts asks to wait, and a folio that cannot be one is caught before asking', async ({ page }) => {
  await page.goto('/reparacion');
  await page.getByLabel('Folio de la reparación').fill('TLAP-RC1-00099');
  await page.getByLabel('Tu teléfono').fill('5512345678');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(refusal(page)).toContainText('Espera una hora');

  await page.getByLabel('Folio de la reparación').fill('123');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(refusal(page)).toContainText('TLAP-RC1-00001');
});
