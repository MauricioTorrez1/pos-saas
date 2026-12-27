import { expect, test } from '@playwright/test';
import { HAMMER_ID, SCREW_ID, STOREFRONT_SLUG, TAKEN_SLUG } from './fake-storefront.ts';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('a buyer without a session browses the storefront, searches and opens a product (F3-01, F3-02)', async ({ page }) => {
  await page.goto(`/tienda/${STOREFRONT_SLUG}`);
  await expect(page).toHaveTitle('Tlapalería E2E');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`/tienda/${STOREFRONT_SLUG}$`));
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Tlapalería E2E');

  const products = page.getByRole('list', { name: 'Productos' }).getByRole('listitem');
  await expect(products).toHaveCount(2);
  await expect(products.first()).toContainText('Cable calibre 12');
  await expect(products.first()).toContainText('$18.50');
  await expect(products.first()).toContainText('por metro, IVA incluido');
  await expect(products.first()).toContainText('Agotado');
  await expect(products.nth(1)).toContainText('Pocas piezas');
  await expect(page.getByText('Tornillo para madera')).toHaveCount(0);

  await page.getByRole('link', { name: /Eléctrico/ }).click();
  await expect(products).toHaveCount(1);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await page.getByRole('searchbox', { name: 'Buscar productos' }).fill('martillo de una');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Resultados de «martillo de una»');
  await page.getByRole('link', { name: 'Martillo de uña' }).click();

  await expect(page).toHaveURL(new RegExp(`/tienda/${STOREFRONT_SLUG}/producto/${HAMMER_ID}$`));
  await expect(page).toHaveTitle('Martillo de uña · Tlapalería E2E');
  await expect(page.getByText('Martillo de acero forjado con mango de fibra.')).toBeVisible();
  const structured = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? '{}');
  expect(structured).toMatchObject({
    '@type': 'Product',
    name: 'Martillo de uña',
    offers: { priceCurrency: 'MXN', price: '189.00', availability: 'https://schema.org/LimitedAvailability' },
  });
});

test('an unpublished product, an unknown storefront and a turned-off one are not found', async ({ page }) => {
  expect((await page.goto(`/tienda/${STOREFRONT_SLUG}/producto/${SCREW_ID}`))?.status()).toBe(404);
  expect((await page.goto('/tienda/no-existe'))?.status()).toBe(404);
  expect((await page.goto('/tienda/NO_ES_SLUG'))?.status()).toBe(404);
});

test('robots.txt opens only the storefronts and the sitemap lists their pages', async ({ request }) => {
  const robots = await (await request.get('/robots.txt')).text();
  expect(robots).toContain('Allow: /tienda/');
  expect(robots).toContain('Disallow: /');
  expect(robots).toMatch(/Sitemap: http:\/\/127\.0\.0\.1:3107\/sitemap\.xml/);

  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).toContain(`/tienda/${STOREFRONT_SLUG}</loc>`);
  expect(sitemap).toContain(`/tienda/${STOREFRONT_SLUG}/producto/${HAMMER_ID}</loc>`);
  expect(sitemap).not.toContain(SCREW_ID);
});

test('the owner sets up the storefront, publishes a product and turns the storefront off', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Tienda en línea' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tienda en línea' })).toBeVisible();

  await page.getByLabel('Dirección de la tienda').fill(TAKEN_SLUG);
  await page.getByRole('button', { name: 'Guardar ajustes' }).click();
  await expect(page.getByText('Otro negocio ya usa esa dirección. Elige otra.')).toBeVisible();

  const screw = page.getByTestId('storefront-product').filter({ hasText: 'Tornillo para madera' });
  await screw.getByLabel('Categoría de Tornillo para madera').fill('Tornillería');
  await screw.getByLabel('Foto (dirección https)').fill('https://cdn.example.com/tornillo.jpg');
  await screw.getByRole('button', { name: 'Publicar' }).click();
  await expect(page.getByText(/Producto publicado/)).toBeVisible();

  await page.goto(`/tienda/${STOREFRONT_SLUG}`);
  await expect(page.getByRole('list', { name: 'Productos' }).getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('img', { name: 'Tornillo para madera' })).toHaveAttribute('src', 'https://cdn.example.com/tornillo.jpg');

  await page.goto('/storefront');
  await page.getByLabel('Tienda encendida').uncheck();
  await page.getByRole('button', { name: 'Guardar ajustes' }).click();
  await expect(page.getByText('Ajustes de la tienda guardados.')).toBeVisible();
  await expect(page.getByText('La tienda está apagada: nadie la ve hasta que la enciendas.')).toBeVisible();
  expect((await page.goto(`/tienda/${STOREFRONT_SLUG}`))?.status()).toBe(404);
});

test('a manager cannot open the storefront settings', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await page.goto('/storefront');
  await expect(page.getByText('Tu rol no incluye esta sección.', { exact: false })).toBeVisible();
});
