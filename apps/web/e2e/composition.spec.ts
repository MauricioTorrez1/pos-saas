import { expect, test } from '@playwright/test';
import { control, signIn } from './sign-in.ts';

/** The ids of `seedIceCream` in the fake core. */
const WAFFLE = '0194f000-0000-7000-8000-00000000c002';
const FLOUR = '0194f000-0000-7000-8000-00000000f001';

test.beforeEach(async ({ page }) => {
  await control(page, { reset: true });
  await control(page, { iceCreamCatalog: true });
});

test('the owner gives a waffle its recipe and its toppings, and marks the flour as not rung up (F4-13, F4-14)', async ({ page }) => {
  await signIn(page);
  await page.goto(`/catalog/${WAFFLE}`);
  const section = page.getByRole('region', { name: 'Receta y extras' });

  await section.getByLabel('Buscar ingrediente para receta').fill('harina');
  await section.getByRole('button', { name: 'Agregar Harina de trigo (kilogramo)' }).click();
  await section.getByLabel('Cantidad de Harina de trigo').fill('0.08');

  await section.getByRole('button', { name: 'Agregar grupo de extras' }).click();
  await section.getByLabel('Nombre del grupo', { exact: true }).fill('Toppings');
  await section.getByLabel('Máximo', { exact: true }).fill('2');
  await section.getByLabel('Opción', { exact: true }).fill('Nutella');
  await section.getByLabel('Precio extra (pesos)').fill('15');
  await section.getByLabel('Buscar ingrediente para Nutella').fill('nutella');
  await section.getByRole('button', { name: 'Agregar Nutella 3 kg (kilogramo)' }).click();
  await section.getByLabel('Cantidad de Nutella 3 kg').fill('0.03');
  await section.getByRole('button', { name: 'Guardar receta y extras' }).click();

  await expect(section.getByText('Receta y extras guardados.')).toBeVisible();
  await page.reload();
  await expect(section.getByLabel('Cantidad de Harina de trigo')).toHaveValue('0.08');
  await expect(section.getByLabel('Precio extra (pesos)')).toHaveValue('15.00');
  await expect(section.getByLabel('Cantidad de Nutella 3 kg')).toHaveValue('0.03');

  await page.goto(`/catalog/${FLOUR}`);
  await section.getByLabel('Se vende en caja').uncheck();
  await expect(section.getByText('Solo un producto que se vende por pieza lleva receta o extras.')).toBeVisible();
  await section.getByRole('button', { name: 'Guardar receta y extras' }).click();
  await expect(section.getByText('Receta y extras guardados.')).toBeVisible();
});

test('the panel says what to fix before sending a recipe the core would refuse', async ({ page }) => {
  await signIn(page);
  await page.goto(`/catalog/${WAFFLE}`);
  const section = page.getByRole('region', { name: 'Receta y extras' });

  await section.getByRole('button', { name: 'Agregar grupo de extras' }).click();
  await section.getByRole('button', { name: 'Guardar receta y extras' }).click();

  await expect(section.getByRole('alert')).toHaveText('Cada grupo necesita un nombre de hasta 60 letras.');
});

test('a manager reads the recipe but cannot change it', async ({ page }) => {
  await control(page, { persona: 'manager' });
  await signIn(page);
  await page.goto(`/catalog/${WAFFLE}`);
  const section = page.getByRole('region', { name: 'Receta y extras' });

  await expect(section.getByLabel('Se vende en caja')).toBeDisabled();
  await expect(section.getByRole('button', { name: 'Guardar receta y extras' })).toHaveCount(0);
});
