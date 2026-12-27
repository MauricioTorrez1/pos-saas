'use server';

import { updateTag } from 'next/cache';
import { redirect } from 'next/navigation';
import { getWebOrdersApi } from '@/lib/server';
import { readOrderSettingsForm } from '@/lib/storefront/orders';
import { STOREFRONT_CACHE_TAG } from '@/lib/storefront/storefront-api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Saves how the storefront takes orders: the reservation time, pickup, delivery and its fee and area.
 *
 * @param form - The order settings form.
 */
export async function saveOrderSettingsAction(form: FormData): Promise<void> {
  const read = readOrderSettingsForm(form);
  if (!read.ok) {
    redirect(`/storefront/pedidos?failed=${read.field}`);
  }
  const result = await (await getWebOrdersApi()).saveSettings(read.settings);
  if (result.ok) {
    updateTag(STOREFRONT_CACHE_TAG);
    redirect('/storefront/pedidos?saved=settings');
  }
  redirect(`/storefront/pedidos?failed=${result.status === 422 ? 'setup' : 'unavailable'}`);
}

/**
 * Cancels a web order that waits for payment, which releases the stock it holds.
 *
 * @param form - `orderId`.
 */
export async function cancelWebOrderAction(form: FormData): Promise<void> {
  const orderId = String(form.get('orderId') ?? '');
  if (!UUID.test(orderId)) {
    redirect('/storefront/pedidos');
  }
  const result = await (await getWebOrdersApi()).cancel(orderId);
  if (result.ok) {
    updateTag(STOREFRONT_CACHE_TAG);
  }
  redirect(`/storefront/pedidos/${orderId}?${result.ok ? 'saved=cancelled' : `failed=${result.status === 409 ? 'closed' : 'unavailable'}`}`);
}
