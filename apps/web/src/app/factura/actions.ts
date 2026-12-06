'use server';

import { headers } from 'next/headers';
import { loadConfig } from '@/lib/config';
import { normalizeReceiver, validateReceiver, type ReceiverInput } from '@/lib/self-invoice/fiscal';
import {
  fetchChallenge,
  issueInvoice,
  lookupTicket,
  type PortalInvoice,
  type PortalResult,
  type PortalTicket,
  type SolvedChallenge,
} from '@/lib/self-invoice/portal-api';
import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { FixedWindowLimiter, visitorAddress } from '@/lib/self-invoice/rate-limit';
import { normalizeTicketCode, parseTotalCents } from '@/lib/self-invoice/ticket-code';

const TEN_MINUTES_MS = 10 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

// Per visitor address (ADR 0087): a person needs two challenges per invoice; the core limits each code on its own.
const challenges = new FixedWindowLimiter(30, TEN_MINUTES_MS);
const invoices = new FixedWindowLimiter(10, ONE_HOUR_MS);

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
export async function requestChallenge(): Promise<PortalResult<Challenge>> {
  if (!challenges.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  return fetchChallenge(loadConfig().coreApiUrl);
}

/**
 * Finds the ticket the buyer typed.
 *
 * @param typedCode the code as typed
 * @param typedTotal the total as typed
 * @param solved the solved challenge
 * @returns the ticket, or why it was not found
 */
export async function findTicket(typedCode: string, typedTotal: string, solved: SolvedChallenge): Promise<PortalResult<PortalTicket>> {
  const code = normalizeTicketCode(typedCode);
  const totalCents = parseTotalCents(typedTotal);
  if (code === null) {
    return refused('invalid_code');
  }
  if (totalCents === null) {
    return refused('invalid_total');
  }
  return lookupTicket(loadConfig().coreApiUrl, code, totalCents, solved);
}

/**
 * Invoices the ticket to the buyer's fiscal data. The privacy notice must be accepted and the hidden trap field must
 * be empty: a person never sees it, a simple bot fills it.
 *
 * @param typedCode the code as typed
 * @param typedTotal the total as typed
 * @param receiver the fiscal data as typed
 * @param privacyNoticeAccepted whether the buyer accepted the privacy notice
 * @param trap the hidden field
 * @param solved the solved challenge
 * @returns the invoice, or why it was not issued
 */
export async function invoiceTicket(
  typedCode: string,
  typedTotal: string,
  receiver: ReceiverInput,
  privacyNoticeAccepted: boolean,
  trap: string,
  solved: SolvedChallenge,
): Promise<PortalResult<PortalInvoice>> {
  const code = normalizeTicketCode(typedCode);
  const totalCents = parseTotalCents(typedTotal);
  if (code === null || totalCents === null) {
    return refused(code === null ? 'invalid_code' : 'invalid_total');
  }
  if (trap !== '' || !privacyNoticeAccepted) {
    return refused('invalid_fiscal_data');
  }
  const normalized = normalizeReceiver(receiver);
  const errors = validateReceiver(normalized);
  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      problem: {
        code: 'invalid_fiscal_data',
        fieldErrors: Object.keys(errors).map((field) => ({ field, code: 'invalid_format' })),
        providerMessage: null,
      },
    };
  }
  if (!invoices.tryAcquire(await visitor())) {
    return refused('rate_limited');
  }
  return issueInvoice(loadConfig().coreApiUrl, code, totalCents, normalized, solved);
}
