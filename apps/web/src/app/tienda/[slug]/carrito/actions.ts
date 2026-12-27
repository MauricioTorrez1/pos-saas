'use server';

import { headers } from 'next/headers';
import { loadConfig } from '@/lib/config';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { FixedWindowLimiter, visitorAddress } from '@/lib/self-invoice/rate-limit';
import { checkOrderBody, fetchOrderChallenge, placeOrder, type PlaceOrderBody, type PublicOrder } from '@/lib/storefront/orders';
import { isStorefrontSlug } from '@/lib/storefront/storefront';

const TEN_MINUTES_MS = 10 * 60 * 1000;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Per visitor address (ADR 0162): a person places one or two orders, retrying a few times at most; the core adds its
// own limits per storefront and the bot challenge.
const challenges = new FixedWindowLimiter(20, TEN_MINUTES_MS);
const checkouts = new FixedWindowLimiter(10, TEN_MINUTES_MS);

function refused<T>(code: string, fieldErrors: { field: string; code: string }[] = []): PortalResult<T> {
  return { ok: false, problem: { code, fieldErrors, providerMessage: null } };
}

async function visitor(): Promise<string> {
  return visitorAddress(await headers());
}

/**
 * Hands the browser a bot challenge for the checkout.
 *
 * @param slug - The storefront.
 * @returns The challenge, or why it could not be given.
 */
export async function requestOrderChallenge(slug: string): Promise<PortalResult<Challenge>> {
  if (!isStorefrontSlug(slug)) {
    return refused('storefront_not_found');
  }
  if (!challenges.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  return fetchOrderChallenge(loadConfig().coreApiUrl, slug);
}

/**
 * Places the order of the cart. The hidden trap field must be empty: a person never sees it and a simple bot fills
 * it; it gets the same answer as a busy storefront.
 *
 * @param slug - The storefront.
 * @param idempotencyKey - The UUIDv7 the browser keeps for this checkout.
 * @param body - The lines and the contact data.
 * @param trap - The hidden field.
 * @param solved - The solved challenge.
 * @returns The order, or why it was not placed.
 */
export async function placeStorefrontOrder(
  slug: string,
  idempotencyKey: string,
  body: PlaceOrderBody,
  trap: string,
  solved: SolvedChallenge,
): Promise<PortalResult<PublicOrder>> {
  if (!isStorefrontSlug(slug)) {
    return refused('storefront_not_found');
  }
  if (!UUID_V7.test(idempotencyKey)) {
    return refused('invalid_order', [{ field: 'idempotencyKey', code: 'invalid' }]);
  }
  const checked = checkOrderBody(body);
  if (!checked.ok) {
    return refused('invalid_order', [{ field: checked.field, code: 'invalid' }]);
  }
  if (!checkouts.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  if (trap !== '') {
    return refused('too_many_requests');
  }
  return placeOrder(loadConfig().coreApiUrl, slug, idempotencyKey, checked.body, solved);
}
