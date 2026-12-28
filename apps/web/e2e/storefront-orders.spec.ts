import { expect, test } from '@playwright/test';
import { HAMMER_ID, STOREFRONT_SLUG } from './fake-storefront.ts';
import { control, signIn } from './sign-in.ts';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('a buyer fills a cart, orders for delivery and the owner cancels the order (F3-03, F3-04)', async ({ page }) => {
  await page.goto(`/tienda/${STOREFRONT_SLUG}/producto/${HAMMER_ID}`);
  await page.getByLabel(/Cantidad/).fill('2');
  await page.getByRole('button', { name: 'Agregar al carrito' }).click();
  await expect(page.getByText('Agregado al carrito.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Carrito (1)' })).toBeVisible();

  await page.getByRole('link', { name: 'Carrito (1)' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Carrito');
  await expect(page.getByTestId('cart-total')).toContainText('$378.00');

  await page.getByLabel('Entrega a domicilio').check();
  await expect(page.getByTestId('cart-total')).toContainText('$428.00');
  await page.getByLabel('Tu nombre').fill('Ana López');
  await page.getByLabel('Tu teléfono').fill('55 1234 5678');
  await page.getByLabel('Dirección de entrega').fill('Av. Juárez 10, Centro');
  await page.getByRole('button', { name: 'Hacer pedido' }).click();

  await expect(page).toHaveURL(new RegExp(`/tienda/${STOREFRONT_SLUG}/pedido/[0-9a-f-]{36}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pedido de Ana López');
  await expect(page.getByText('Esperando pago').first()).toBeVisible();
  await expect(page.getByTestId('order-total')).toContainText('$428.00');
  await expect(page.getByRole('link', { name: 'Carrito', exact: true })).toBeVisible();

  await signIn(page);
  await page.goto('/storefront');
  await page.getByRole('link', { name: 'Pedidos web' }).click();
  const rows = page.getByTestId('web-order');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Ana López');
  await expect(rows.first()).toContainText('$428.00');
  await rows.first().getByRole('link').click();

  await expect(page.getByTestId('web-order-line')).toContainText('Martillo de uña');
  await page.getByRole('button', { name: 'Cancelar pedido y liberar productos' }).click();
  await expect(page.getByText('Pedido cancelado. Sus productos volvieron a la venta.')).toBeVisible();
});

test('the checkout refuses an order the stock cannot cover and keeps the cart', async ({ page }) => {
  await page.goto(`/tienda/${STOREFRONT_SLUG}/producto/${HAMMER_ID}`);
  await page.getByLabel(/Cantidad/).fill('4');
  await page.getByRole('button', { name: 'Agregar al carrito' }).click();
  await page.getByRole('link', { name: 'Carrito (1)' }).click();

  await page.getByLabel('Tu nombre').fill('Ana López');
  await page.getByLabel('Tu teléfono').fill('5512345678');
  await page.getByRole('button', { name: 'Hacer pedido' }).click();

  await expect(page.getByRole('alert').filter({ hasText: 'Ya no alcanza la existencia' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tienda/${STOREFRONT_SLUG}/carrito$`));
  await expect(page.getByRole('link', { name: 'Carrito (1)' })).toBeVisible();
});

test('a paid order links to its sale of the online shop with the VAT of each line (F3-06)', async ({ page }) => {
  await page.goto(`/tienda/${STOREFRONT_SLUG}/producto/${HAMMER_ID}`);
  await page.getByLabel(/Cantidad/).fill('2');
  await page.getByRole('button', { name: 'Agregar al carrito' }).click();
  await page.getByRole('link', { name: 'Carrito (1)' }).click();
  await page.getByLabel('Tu nombre').fill('Ana López');
  await page.getByLabel('Tu teléfono').fill('55 1234 5678');
  await page.getByRole('button', { name: 'Hacer pedido' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pedido de Ana López');
  await control(page, { payWebOrders: true });

  await signIn(page);
  await page.goto('/storefront/pedidos');
  await page.getByTestId('web-order').first().getByRole('link').click();
  await expect(page.getByTestId('web-order-line')).toContainText('se volvió venta');
  await expect(page.getByRole('button', { name: 'Cancelar pedido y liberar productos' })).toHaveCount(0);
  await page.getByTestId('web-order-sale-link').click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Venta WEB-000001');
  await expect(page.getByTestId('web-sale-line')).toContainText('Martillo de uña');
  await expect(page.getByTestId('web-sale-line')).toContainText('IVA 16%');
  await expect(page.getByTestId('web-sale-total')).toHaveText('$378.00');
  await expect(page.getByText('Pago en línea: $378.00')).toBeVisible();
  await page.getByRole('link', { name: '← Pedido web' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pedido de Ana López');
});
