import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { normalizeReceiver, rfcKind, validateReceiver, type ReceiverInput } from './fiscal';
import { fieldMessages, problemMessage } from './messages';
import { issueInvoice } from './portal-api';
import { hasLeadingZeroBits, solveChallenge } from './proof-of-work';
import { FixedWindowLimiter, visitorAddress } from './rate-limit';
import { normalizeTicketCode, parseTotalCents } from './ticket-code';

const VALID: ReceiverInput = {
  legalName: 'acme  ferretería',
  taxId: 'abc010203ab1',
  taxRegime: '601',
  cfdiUse: 'g03',
  zipCode: '64000',
  email: '',
};

describe('the fiscal data of the portal', () => {
  it('normalizes what was typed the way the SAT reads it', () => {
    expect(normalizeReceiver(VALID)).toEqual({ ...VALID, legalName: 'ACME FERRETERÍA', taxId: 'ABC010203AB1', cfdiUse: 'G03' });
  });

  it('accepts valid data of a company', () => {
    expect(validateReceiver(normalizeReceiver(VALID))).toEqual({});
  });

  it('tells a company RFC from a person RFC and refuses impossible dates', () => {
    expect(rfcKind('ABC010203AB1')).toBe('company');
    expect(rfcKind('GOMA800229AB1')).toBe('person');
    expect(rfcKind('ABC011303AB1')).toBeNull();
    expect(rfcKind('ABC0102')).toBeNull();
  });

  it('points at an invalid RFC, the generic RFC, a regime of the wrong kind and a short ZIP code', () => {
    expect(validateReceiver(normalizeReceiver({ ...VALID, taxId: 'ABC0102' })).taxId).toMatch(/no es válido/u);
    expect(validateReceiver(normalizeReceiver({ ...VALID, taxId: 'XAXX010101000' })).taxId).toMatch(/genérico/u);
    expect(validateReceiver(normalizeReceiver({ ...VALID, taxRegime: '612' })).taxRegime).toMatch(/personas físicas/u);
    expect(validateReceiver(normalizeReceiver({ ...VALID, cfdiUse: 'D01' })).cfdiUse).toMatch(/personas físicas/u);
    expect(validateReceiver(normalizeReceiver({ ...VALID, zipCode: '640' })).zipCode).toBeDefined();
    expect(validateReceiver(normalizeReceiver({ ...VALID, email: 'no-es-correo' })).email).toBeDefined();
  });
});

describe('the code and the total of the ticket', () => {
  it('reads the code like the core: case, dashes and look-alike letters do not matter', () => {
    expect(normalizeTicketCode(' pf2x-dszr-14do ')).toBe('PF2XDSZR14D0');
    expect(normalizeTicketCode('IL00 0000 0000')).toBe('110000000000');
    expect(normalizeTicketCode('PF2X-DSZR')).toBeNull();
    expect(normalizeTicketCode('UUUU-UUUU-UUUU')).toBeNull();
  });

  it('reads a total in pesos as integer cents, never as a float', () => {
    expect(parseTotalCents('$1,234.5')).toBe(123450);
    expect(parseTotalCents('116')).toBe(11600);
    expect(parseTotalCents('0.1')).toBe(10);
    expect(parseTotalCents('1.234')).toBeNull();
    expect(parseTotalCents('0')).toBeNull();
    expect(parseTotalCents('abc')).toBeNull();
  });
});

describe('the bot challenge', () => {
  it('counts leading zero bits bit by bit', () => {
    expect(hasLeadingZeroBits(Uint8Array.of(0x00, 0x1f), 11)).toBe(true);
    expect(hasLeadingZeroBits(Uint8Array.of(0x00, 0x1f), 12)).toBe(false);
    expect(hasLeadingZeroBits(Uint8Array.of(0xff), 0)).toBe(true);
  });

  it('finds a nonce whose hash the core accepts', async () => {
    const challenge = { challenge: '1767225600.8.abc.signature', bits: 8 };
    const nonce = await solveChallenge(challenge);
    const hash = createHash('sha256').update(`${challenge.challenge}:${nonce}`).digest();
    expect(hash[0]).toBe(0);
  });
});

describe('the limit per visitor', () => {
  it('refuses past the allowance and forgives after the window', () => {
    let now = 0;
    const limiter = new FixedWindowLimiter(2, 1000, () => now);
    expect([limiter.tryAcquire('a'), limiter.tryAcquire('a'), limiter.tryAcquire('a')]).toEqual([true, true, false]);
    expect(limiter.tryAcquire('b')).toBe(true);
    now = 1000;
    expect(limiter.tryAcquire('a')).toBe(true);
  });

  it('refuses new visitors when full instead of growing without bound', () => {
    const limiter = new FixedWindowLimiter(5, 1000, () => 0, 2);
    expect([limiter.tryAcquire('a'), limiter.tryAcquire('b'), limiter.tryAcquire('c')]).toEqual([true, true, false]);
  });

  it('takes the first forwarded address as the visitor', () => {
    expect(visitorAddress(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
    expect(visitorAddress(new Headers())).toBe('unknown');
  });
});

describe('the calls to the core and their messages', () => {
  it('sends the accepted notice and no empty e-mail, and reads the field errors of a refusal', async () => {
    let sent: unknown = null;
    const fetcher = (async (_url: URL, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ code: 'invalid_fiscal_data', errors: [{ field: 'receiver.taxId', code: 'invalid_format' }] }), {
        status: 422,
      });
    }) as unknown as typeof fetch;

    const result = await issueInvoice(new URL('http://core'), 'PF2XDSZR14D2', 11600, normalizeReceiver(VALID), { challenge: 'c', solution: '1' }, fetcher);

    expect(sent).toMatchObject({ privacyNoticeAccepted: true, receiver: { email: null, taxId: 'ABC010203AB1' } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(problemMessage(result.problem)).toBe('Revisa los datos marcados.');
      expect(fieldMessages(result.problem.fieldErrors)).toEqual({ taxId: 'El formato no es válido.' });
    }
  });

  it('turns a core that does not answer into a message, not an error', async () => {
    const fetcher = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const result = await issueInvoice(new URL('http://core'), 'X', 1, normalizeReceiver(VALID), { challenge: 'c', solution: '1' }, fetcher);
    expect(result).toEqual({ ok: false, problem: { code: 'unavailable', fieldErrors: [], providerMessage: null } });
    expect(problemMessage({ code: 'something-new' })).toMatch(/No pudimos comunicarnos/u);
  });
});
