/**
 * The public self-invoicing endpoints of the core (ADR 0091), in memory, for the Playwright tests: one ticket that
 * can be invoiced, the same answer for an unknown code and a wrong total, an RFC the SAT refuses, and the download.
 * The challenge asks for zero bits, so any nonce solves it.
 */
import type { IncomingMessage } from 'node:http';

/** The ticket the tests invoice: code and total as the register prints them. */
export const PORTAL_TICKET = { code: 'PF2XDSZR14D2', totalCents: 11600 };
/** An RFC with a valid format that the fake SAT refuses. */
export const REFUSED_RFC = 'XYZ010203AB1';

interface Send {
  send: (status: number, body?: unknown) => void;
  sendRaw: (status: number, contentType: string, body: string) => void;
  readBody: () => Promise<string>;
}

let invoicedTo: string | null = null;

/** Forgets the invoice of the test ticket. */
export function resetSelfInvoice(): void {
  invoicedTo = null;
}

function ticket() {
  return {
    businessName: 'Tlapalería Torres',
    folio: 87,
    day: '2026-12-05',
    totalCents: PORTAL_TICKET.totalCents,
    lastDay: '2026-12-31',
    state: invoicedTo === null ? 'AVAILABLE' : 'ALREADY_INVOICED',
  };
}

/**
 * Answers a request if it is one of the portal endpoints.
 *
 * @param request the request
 * @param url its parsed address
 * @param io how to answer
 * @returns whether it answered
 */
export async function handleSelfInvoice(request: IncomingMessage, url: URL, io: Send): Promise<boolean> {
  if (url.pathname === '/public/self-invoice/challenge' && request.method === 'GET') {
    io.send(200, { challenge: `${Date.now()}.0.e2e.signature`, bits: 0 });
    return true;
  }
  if (url.pathname === '/public/self-invoice/lookup' && request.method === 'POST') {
    const body = JSON.parse(await io.readBody()) as { code: string; totalCents: number; solution?: string };
    if (!body.solution) {
      io.send(403, { code: 'challenge_failed' });
    } else if (body.code !== PORTAL_TICKET.code || body.totalCents !== PORTAL_TICKET.totalCents) {
      io.send(404, { code: 'ticket_not_found' });
    } else {
      io.send(200, ticket());
    }
    return true;
  }
  if (url.pathname === '/public/self-invoice' && request.method === 'POST') {
    const body = JSON.parse(await io.readBody()) as { code: string; totalCents: number; receiver: { taxId: string } };
    if (body.code !== PORTAL_TICKET.code || body.totalCents !== PORTAL_TICKET.totalCents) {
      io.send(404, { code: 'ticket_not_found' });
    } else if (body.receiver.taxId === REFUSED_RFC) {
      io.send(422, { code: 'provider_rejected', providerMessage: 'El RFC del receptor no existe en la lista de contribuyentes' });
    } else if (invoicedTo !== null && invoicedTo !== body.receiver.taxId) {
      io.send(409, { code: 'already_invoiced' });
    } else {
      invoicedTo = body.receiver.taxId;
      io.send(201, {
        fiscalUuid: '6f2b1c9e-4a1d-4c3b-9d2e-1a2b3c4d5e6f',
        folio: 87,
        totalCents: PORTAL_TICKET.totalCents,
        emailSent: true,
        downloadToken: 'e2e.link.token.signature',
      });
    }
    return true;
  }
  const file = /^\/public\/self-invoice\/files\/(pdf|xml)$/u.exec(url.pathname);
  if (file && request.method === 'GET') {
    if (url.searchParams.get('link') !== 'e2e.link.token.signature') {
      io.send(404, { code: 'invalid_link' });
    } else if (file[1] === 'pdf') {
      io.sendRaw(200, 'application/pdf', '%PDF-1.4 e2e');
    } else {
      io.sendRaw(200, 'application/xml', '<cfdi:Comprobante/>');
    }
    return true;
  }
  return false;
}
