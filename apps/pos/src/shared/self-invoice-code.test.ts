import { describe, expect, it } from 'vitest';

import { formatSelfInvoiceCode, selfInvoiceCode } from './self-invoice-code';

describe('selfInvoiceCode', () => {
  it('writes the last 60 bits of the sale id in Crockford base 32, like the core and PostgreSQL', () => {
    // The same vectors are in the core (SelfInvoiceGuardsTest).
    expect(selfInvoiceCode('01900000-0000-7000-8000-000000000000')).toBe('000000000000');
    expect(selfInvoiceCode('01900000-0000-7000-8fff-ffffffffffff')).toBe('ZZZZZZZZZZZZ');
    expect(selfInvoiceCode('0192f6d3-1c4b-7a2e-9b3c-5d6e7f8091a2')).toBe('PF2XDSZR14D2');
    expect(selfInvoiceCode('0192F6D3-1C4B-7A2E-9B3C-5D6E7F8091A2')).toBe('PF2XDSZR14D2');
  });

  it('refuses what is not a UUID', () => {
    expect(() => selfInvoiceCode('T1-000087')).toThrow(RangeError);
  });

  it('prints the code in three groups of four', () => {
    expect(formatSelfInvoiceCode('PF2XDSZR14D2')).toBe('PF2X-DSZR-14D2');
  });
});
