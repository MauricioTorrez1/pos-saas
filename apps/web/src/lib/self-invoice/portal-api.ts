import type { Challenge } from './proof-of-work';
import type { ReceiverInput } from './fiscal';

/** What the portal shows of a ticket (core `SelfInvoiceTicket`). */
export interface PortalTicket {
  businessName: string;
  folio: number;
  day: string;
  totalCents: number;
  lastDay: string;
  state: 'AVAILABLE' | 'ALREADY_INVOICED' | 'OUT_OF_WINDOW' | 'IN_GLOBAL' | 'HAS_RETURNS';
}

/** The stamped invoice (core `SelfInvoiceResult`). */
export interface PortalInvoice {
  fiscalUuid: string;
  folio: number;
  totalCents: number;
  emailSent: boolean;
  downloadToken: string;
}

/** A refusal of the core, by its `code`, with the field errors of invalid fiscal data. */
export interface PortalProblem {
  code: string;
  fieldErrors: { field: string; code: string }[];
  providerMessage: string | null;
}

export type PortalResult<T> = { ok: true; value: T } | { ok: false; problem: PortalProblem };

/** What a bot-checked request to the core carries. */
export interface SolvedChallenge {
  challenge: string;
  solution: string;
}

const REQUEST_TIMEOUT_MS = 30_000;

function unavailable(): PortalProblem {
  return { code: 'unavailable', fieldErrors: [], providerMessage: null };
}

async function problemOf(response: Response): Promise<PortalProblem> {
  try {
    const body = (await response.json()) as { code?: unknown; errors?: unknown; providerMessage?: unknown };
    const fieldErrors = Array.isArray(body.errors)
      ? body.errors.filter(
          (error): error is { field: string; code: string } =>
            typeof error === 'object' && error !== null && typeof error.field === 'string' && typeof error.code === 'string',
        )
      : [];
    return {
      code: typeof body.code === 'string' ? body.code : 'unavailable',
      fieldErrors,
      providerMessage: typeof body.providerMessage === 'string' ? body.providerMessage : null,
    };
  } catch {
    return unavailable();
  }
}

/**
 * Calls a public endpoint of the core from the panel's server and turns its answer into a result. The self-invoicing
 * portal and the repair status page (ADR 0137) share it.
 *
 * @param coreApiUrl the address of the core
 * @param path the endpoint
 * @param init the method and body
 * @param fetcher HTTP client; tests pass a fake
 * @returns the body of a success, or the refusal by its `code`
 */
export async function callPublicCore<T>(
  coreApiUrl: URL,
  path: string,
  init: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<T>> {
  try {
    const response = await fetcher(new URL(path, coreApiUrl), {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...((init.headers as Record<string, string> | undefined) ?? {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { ok: false, problem: await problemOf(response) };
    }
    return { ok: true, value: (await response.json()) as T };
  } catch {
    return { ok: false, problem: unavailable() };
  }
}

/**
 * Asks the core for a bot challenge. Runs on the panel's server; the browser solves it.
 *
 * @param coreApiUrl the address of the core
 * @param fetcher HTTP client; tests pass a fake
 */
export function fetchChallenge(coreApiUrl: URL, fetcher: typeof fetch = fetch): Promise<PortalResult<Challenge>> {
  return callPublicCore<Challenge>(coreApiUrl, '/public/self-invoice/challenge', { method: 'GET' }, fetcher);
}

/**
 * Finds a ticket by its code and total.
 *
 * @param coreApiUrl the address of the core
 * @param code the normalized code
 * @param totalCents the total of the ticket
 * @param solved the solved challenge
 * @param fetcher HTTP client; tests pass a fake
 */
export function lookupTicket(
  coreApiUrl: URL,
  code: string,
  totalCents: number,
  solved: SolvedChallenge,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<PortalTicket>> {
  return callPublicCore<PortalTicket>(
    coreApiUrl,
    '/public/self-invoice/lookup',
    { method: 'POST', body: JSON.stringify({ code, totalCents, ...solved }) },
    fetcher,
  );
}

/**
 * Invoices a ticket to the buyer's fiscal data.
 *
 * @param coreApiUrl the address of the core
 * @param code the normalized code
 * @param totalCents the total of the ticket
 * @param receiver the normalized fiscal data
 * @param solved the solved challenge
 * @param fetcher HTTP client; tests pass a fake
 */
export function issueInvoice(
  coreApiUrl: URL,
  code: string,
  totalCents: number,
  receiver: ReceiverInput,
  solved: SolvedChallenge,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<PortalInvoice>> {
  const body = {
    code,
    totalCents,
    ...solved,
    privacyNoticeAccepted: true,
    receiver: { ...receiver, email: receiver.email === '' ? null : receiver.email },
  };
  return callPublicCore<PortalInvoice>(coreApiUrl, '/public/self-invoice', { method: 'POST', body: JSON.stringify(body) }, fetcher);
}
