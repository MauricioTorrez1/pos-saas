/**
 * The public status endpoints of a repair in the core (ADR 0137), in memory, for the Playwright tests: one order that is
 * ready, the same answer for an unknown folio and a wrong phone, and a folio that is locked after too many failures. The
 * challenge asks for zero bits, so any nonce solves it.
 */
import type { IncomingMessage } from 'node:http';

/** The order the tests look up: folio and phone as the receipt and the register keep them. */
export const REPAIR_ORDER = { folio: 'TLAP-RC1-00001', phone: '5512345678' };
/** A folio the fake treats as locked by too many failed attempts. */
export const LOCKED_FOLIO = 'TLAP-RC1-00099';

interface Send {
  send: (status: number, body?: unknown) => void;
  readBody: () => Promise<string>;
}

/**
 * Answers a request if it is one of the status endpoints.
 *
 * @param request the request
 * @param url its parsed address
 * @param io how to answer
 * @returns whether it answered
 */
export async function handleRepairStatus(request: IncomingMessage, url: URL, io: Send): Promise<boolean> {
  if (url.pathname === '/public/repair-status/challenge' && request.method === 'GET') {
    io.send(200, { challenge: `${Date.now()}.0.e2e.signature`, bits: 0 });
    return true;
  }
  if (url.pathname === '/public/repair-status/lookup' && request.method === 'POST') {
    const body = JSON.parse(await io.readBody()) as { folio: string; phone: string; solution?: string };
    if (!body.solution) {
      io.send(403, { code: 'challenge_failed' });
    } else if (body.folio === LOCKED_FOLIO) {
      io.send(429, { code: 'too_many_attempts' });
    } else if (body.folio !== REPAIR_ORDER.folio || body.phone.slice(-10) !== REPAIR_ORDER.phone) {
      io.send(404, { code: 'repair_not_found' });
    } else {
      io.send(200, {
        folio: REPAIR_ORDER.folio,
        status: 'ready',
        receivedAt: '2026-12-20T16:00:00Z',
        updatedAt: '2026-12-23T18:30:00Z',
        history: [
          { status: 'diagnosing', changedAt: '2026-12-21T15:00:00Z' },
          { status: 'quoted', changedAt: '2026-12-21T19:00:00Z' },
          { status: 'in_repair', changedAt: '2026-12-22T15:00:00Z' },
          { status: 'ready', changedAt: '2026-12-23T18:30:00Z' },
        ],
        warrantyUntil: null,
      });
    }
    return true;
  }
  return false;
}
