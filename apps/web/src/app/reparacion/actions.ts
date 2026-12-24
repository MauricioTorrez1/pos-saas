'use server';

import { headers } from 'next/headers';
import { loadConfig } from '@/lib/config';
import {
  fetchRepairChallenge,
  lookupRepairStatus,
  normalizeRepairFolio,
  phoneDigits,
  type RepairStatus,
} from '@/lib/repair-status/repair-status';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { FixedWindowLimiter, visitorAddress } from '@/lib/self-invoice/rate-limit';

const TEN_MINUTES_MS = 10 * 60 * 1000;

// Per visitor address (ADR 0137): a person needs one challenge per lookup and rarely more than a few lookups; the core
// limits each folio on its own, whoever asks.
const challenges = new FixedWindowLimiter(20, TEN_MINUTES_MS);
const lookups = new FixedWindowLimiter(10, TEN_MINUTES_MS);

function refused<T>(code: string): PortalResult<T> {
  return { ok: false, problem: { code, fieldErrors: [], providerMessage: null } };
}

async function visitor(): Promise<string> {
  return visitorAddress(await headers());
}

/**
 * Hands the browser a bot challenge from the core.
 *
 * @returns the challenge, or why it could not be given
 */
export async function requestRepairChallenge(): Promise<PortalResult<Challenge>> {
  if (!challenges.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  return fetchRepairChallenge(loadConfig().coreApiUrl);
}

/**
 * Finds the state of the repair of a folio and a phone. The hidden trap field must be empty: a person never sees it, a
 * simple bot fills it, and it gets the same answer as a wrong phone.
 *
 * @param typedFolio the folio as typed
 * @param typedPhone the phone as typed
 * @param trap the hidden field
 * @param solved the solved challenge
 * @returns the state and its dates, or why it was not found
 */
export async function findRepairStatus(
  typedFolio: string,
  typedPhone: string,
  trap: string,
  solved: SolvedChallenge,
): Promise<PortalResult<RepairStatus>> {
  const folio = normalizeRepairFolio(typedFolio);
  const phone = phoneDigits(typedPhone);
  if (folio === null) {
    return refused('invalid_folio');
  }
  if (phone === null) {
    return refused('invalid_phone');
  }
  if (!lookups.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  if (trap !== '') {
    return refused('repair_not_found');
  }
  return lookupRepairStatus(loadConfig().coreApiUrl, folio, phone, solved);
}
