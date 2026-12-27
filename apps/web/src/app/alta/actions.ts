'use server';

import { headers } from 'next/headers';
import { loadConfig } from '@/lib/config';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { FixedWindowLimiter, visitorAddress } from '@/lib/self-invoice/rate-limit';
import { fetchSignupChallenge, readSignupForm, submitSignup, type SignupResult } from '@/lib/signup/signup';

const ONE_HOUR_MS = 60 * 60 * 1000;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

// Per visitor address (ADR 0156): a person creates one business, maybe after a typo or two. The core also limits the
// sign-ups in total and per e-mail, whoever asks.
const challenges = new FixedWindowLimiter(10, ONE_HOUR_MS);
const signups = new FixedWindowLimiter(3, ONE_HOUR_MS);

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
export async function requestSignupChallenge(): Promise<PortalResult<Challenge>> {
  if (!challenges.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  return fetchSignupChallenge(loadConfig().coreApiUrl);
}

/**
 * Creates a business from the public page. The hidden trap field must be empty: a person never sees it, a simple bot
 * fills it, and it gets the same answer as a failed bot check.
 *
 * @param idempotencyKey the UUIDv7 the page got when it opened
 * @param values what the visitor typed
 * @param trap the hidden field
 * @param solved the solved challenge
 * @returns the business, or why it was not created
 */
export async function signUpAction(
  idempotencyKey: string,
  values: Record<string, string>,
  trap: string,
  solved: SolvedChallenge,
): Promise<PortalResult<SignupResult>> {
  const read = readSignupForm(values);
  if ('problem' in read || !UUID_V7.test(idempotencyKey)) {
    return refused('invalid_request');
  }
  if (!signups.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  if (trap !== '') {
    return refused('challenge_failed');
  }
  return submitSignup(loadConfig().coreApiUrl, idempotencyKey, read.form, solved);
}
