import { expect, test, type Page } from '@playwright/test';

const FAKE_URL = 'http://127.0.0.1:4017';

async function fillFiscalData(page: Page, taxId: string): Promise<void> {
  await page.getByLabel('RFC').fill(taxId);
  await page.getByLabel('Nombre o razón social').fill('Acme Ferretería');
  await page.getByLabel('Régimen fiscal').selectOption('601');
  await page.getByLabel('Código postal fiscal').fill('64000');
  await page.getByLabel('Correo para recibirla (opcional)').fill('compras@example.com');
}

test.beforeEach(async ({ page }) => {
  await page.request.post(`${FAKE_URL}/__control`, { data: { reset: true } });
});

test('a buyer opens the QR of the ticket without signing in, invoices it and downloads the PDF', async ({ page }) => {
  await page.goto('/factura?codigo=PF2XDSZR14D2');
  await expect(page.getByRole('heading', { name: 'Factura tu compra' })).toBeVisible();
  await expect(page.getByLabel('Código del ticket')).toHaveValue('PF2XDSZR14D2');

  await page.getByLabel('Total del ticket').fill('116.00');
  await page.getByRole('button', { name: 'Buscar ticket' }).click();
  await expect(page.getByText('Tlapalería Torres')).toBeVisible();
  await expect(page.getByText(/Puedes facturarlo hasta el 31 de diciembre de 2026/u)).toBeVisible();

  await fillFiscalData(page, 'ABC010203AB1');
  await page.getByRole('button', { name: 'Facturar' }).click();
  await expect(page.getByText('Para facturar, acepta el aviso de privacidad.')).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Facturar' }).click();

  await expect(page.getByText(/quedó timbrada\. También te la enviamos por correo\./u)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Descargar PDF' }).click();
  expect((await download).suggestedFilename()).toBe('factura-e2e');
});

test('an invalid RFC is pointed out before anything is sent, and a refusal of the SAT is explained', async ({ page }) => {
  await page.goto('/factura');
  await page.getByLabel('Código del ticket').fill('pf2x-dszr-14d2');
  await page.getByLabel('Total del ticket').fill('$116');
  await page.getByRole('button', { name: 'Buscar ticket' }).click();
  await expect(page.getByText('Tlapalería Torres')).toBeVisible();

  await fillFiscalData(page, 'ABC0102');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Facturar' }).click();
  await expect(page.getByText(/El RFC no es válido/u)).toBeVisible();

  await page.getByLabel('RFC').fill('XYZ010203AB1');
  await page.getByRole('button', { name: 'Facturar' }).click();
  await expect(page.getByText(/El SAT rechazó los datos fiscales/u)).toBeVisible();
});

test('a wrong total finds nothing, without saying whether the code exists', async ({ page }) => {
  await page.goto('/factura');
  await page.getByLabel('Código del ticket').fill('PF2XDSZR14D2');
  await page.getByLabel('Total del ticket').fill('115.00');
  await page.getByRole('button', { name: 'Buscar ticket' }).click();
  await expect(page.getByText(/No encontramos un ticket con ese código y ese total/u)).toBeVisible();
});

test('the privacy notice is public too', async ({ page }) => {
  await page.goto('/factura/aviso-de-privacidad');
  await expect(page.getByRole('heading', { name: 'Aviso de privacidad simplificado' })).toBeVisible();
});
