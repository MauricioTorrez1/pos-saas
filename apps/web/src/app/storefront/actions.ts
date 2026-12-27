'use server';

import { updateTag } from 'next/cache';
import { redirect } from 'next/navigation';
import { getStorefrontApi } from '@/lib/server';
import { STOREFRONT_CACHE_TAG } from '@/lib/storefront/storefront-api';
import { readPublicationForm, readSettingsForm, storefrontFailureOf } from '@/lib/storefront/storefront-form';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Where the screen comes back to, keeping the search of the product list. After a change that reached the core it
 * also forgets the public answers this panel kept, so the owner sees the storefront as it is now.
 */
function back(form: FormData, outcome: Record<string, string>): string {
  if (outcome.saved) {
    updateTag(STOREFRONT_CACHE_TAG);
  }
  const params = new URLSearchParams(outcome);
  const query = form.get('returnQuery');
  if (typeof query === 'string' && query) {
    params.set('q', query.slice(0, 80));
  }
  if (form.get('returnPublished') === '1') {
    params.set('publicados', '1');
  }
  return `/storefront?${params}`;
}

/**
 * Saves the settings of the storefront: its address, name, description, whether it is on and the web stock margin.
 *
 * @param form - The settings form.
 */
export async function saveStorefrontSettingsAction(form: FormData): Promise<void> {
  const read = readSettingsForm(form);
  if (!read.ok) {
    redirect(back(form, { failed: read.field }));
  }
  const result = await (await getStorefrontApi()).saveSettings(read.settings);
  redirect(back(form, result.ok ? { saved: 'settings' } : { failed: storefrontFailureOf(result.status, result.problem) }));
}

/**
 * Publishes a product, or saves its storefront fields.
 *
 * @param form - `productId` and the storefront fields.
 */
export async function publishProductAction(form: FormData): Promise<void> {
  const productId = String(form.get('productId') ?? '');
  const read = readPublicationForm(form);
  if (!UUID.test(productId)) {
    redirect(back(form, { failed: 'invalid' }));
  }
  if (!read.ok) {
    redirect(back(form, { failed: read.field }));
  }
  const result = await (await getStorefrontApi()).publish(productId, read.publication);
  redirect(back(form, result.ok ? { saved: 'product' } : { failed: storefrontFailureOf(result.status, result.problem) }));
}

/**
 * Takes a product off the storefront.
 *
 * @param form - `productId`.
 */
export async function unpublishProductAction(form: FormData): Promise<void> {
  const productId = String(form.get('productId') ?? '');
  if (!UUID.test(productId)) {
    redirect(back(form, { failed: 'invalid' }));
  }
  const result = await (await getStorefrontApi()).unpublish(productId);
  redirect(back(form, result.ok ? { saved: 'unpublished' } : { failed: storefrontFailureOf(result.status, result.problem) }));
}
