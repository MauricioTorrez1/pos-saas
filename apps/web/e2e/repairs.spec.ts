import { expect, test, type Page } from '@playwright/test';
import { REPAIR_ERASED, REPAIR_WITH_PHOTOS, REPAIR_WITHOUT_PHOTOS } from './fake-repairs.ts';
import { control, FAKE_URL, signIn } from './sign-in.ts';

async function repairs(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.request.post(`${FAKE_URL}/__repairs`, { data: patch });
}

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
});

test('the owner finds a repair and sees its intake photos in thumbnails and in a larger view', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Reparaciones' }).click();
  await expect(page.getByTestId('repair-row')).toHaveCount(3);
  await page.getByLabel('Buscar por folio, cliente o teléfono').fill('ana');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByTestId('repair-row')).toHaveCount(1);
  await page.getByRole('link', { name: 'TLAP-RC1-00003' }).click();

  await expect(page.getByTestId('repair-detail')).toContainText('Taladro rotomartillo');
  await expect(page.getByTestId('repair-detail')).toContainText('$450.00');
  const thumbnails = page.getByRole('list', { name: 'Fotos de recepción' }).getByRole('img');
  await expect(thumbnails).toHaveCount(3);
  await expect.poll(() => thumbnails.first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

  await page.getByRole('button', { name: /Foto 2 de 3/ }).click();
  const viewer = page.getByRole('dialog', { name: 'Foto 2 de 3' });
  await expect(viewer.getByRole('img')).toBeVisible();
  await viewer.getByRole('button', { name: 'Siguiente' }).click();
  await expect(page.getByRole('dialog', { name: 'Foto 3 de 3' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the photos get new addresses before the old ones expire', async ({ page }) => {
  await repairs(page, { photoTtlSeconds: 36 });
  await signIn(page);
  await page.goto(`/repairs/${REPAIR_WITH_PHOTOS}`);
  const first = page.getByRole('list', { name: 'Fotos de recepción' }).getByRole('img').first();
  await expect(first).toHaveAttribute('src', /signature=1$/);

  await expect(first).toHaveAttribute('src', /signature=2$/, { timeout: 15_000 });
  await expect.poll(() => first.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
});

test('an order without photos, an erased customer and a storage that fails are explained in plain words', async ({ page }) => {
  await signIn(page);
  await page.goto(`/repairs/${REPAIR_WITHOUT_PHOTOS}`);
  await expect(page.getByText('No se tomaron fotos al recibir este equipo.')).toBeVisible();

  await page.goto(`/repairs/${REPAIR_ERASED}`);
  await expect(page.getByTestId('repair-detail')).toContainText('Cliente borrado');
  await expect(page.getByTestId('repair-detail')).not.toContainText('Teléfono');
  await expect(page.getByText('Las fotos se borraron porque el cliente pidió borrar sus datos.')).toBeVisible();

  await repairs(page, { storageDown: true });
  await page.goto(`/repairs/${REPAIR_WITH_PHOTOS}`);
  await expect(page.getByRole('alert')).toHaveText('El almacén de fotos no responde ahora. Intenta de nuevo en unos minutos.');
  await repairs(page, { storageDown: false });
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByRole('list', { name: 'Fotos de recepción' }).getByRole('img')).toHaveCount(3);
});

test('a role without the photo permission sees the order but not the photos, and a cashier sees neither', async ({ page }) => {
  await repairs(page, { photosForbidden: true });
  await control(page, { persona: 'manager' });
  await signIn(page);
  await page.goto(`/repairs/${REPAIR_WITH_PHOTOS}`);
  await expect(page.getByTestId('repair-detail')).toContainText('Taladro rotomartillo');
  await expect(page.getByRole('heading', { name: 'Fotos de recepción' })).toHaveCount(0);

  await control(page, { persona: 'cashier' });
  await page.goto('/repairs');
  await expect(page.getByText('Tu rol no incluye esta sección.')).toBeVisible();
});
