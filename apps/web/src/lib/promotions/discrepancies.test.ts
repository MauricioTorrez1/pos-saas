import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { describeRule, formatDifference, parseDiscrepancyFilter, registerOptions } from './discrepancies';
import { createPromotionsApi, type Discrepancy } from './promotions-api';

const REGISTER_A = '0193a000-0000-7000-8000-0000000000c1';
const REGISTER_B = '0193a000-0000-7000-8000-0000000000c2';

function sale(registerId: string, registerName: string | null): Discrepancy {
  return {
    id: `${registerId}-d`,
    saleId: `${registerId}-s`,
    folio: 1,
    registerId,
    registerName,
    completedAt: '2026-12-20T18:00:00Z',
    detectedAt: '2026-12-20T18:00:01Z',
    reason: 'discount_differs',
    appliedDiscountCents: 6_000,
    expectedDiscountCents: 5_000,
    error: null,
    lines: [],
    review: null,
  };
}

describe('flagged sales filter', () => {
  it('keeps valid days, a register id and a state, and drops anything malformed', () => {
    expect(parseDiscrepancyFilter({ from: '2026-12-01', to: '2026-12-31', register: REGISTER_A.toUpperCase(), state: 'all' })).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      registerId: REGISTER_A,
      state: 'all',
    });
    expect(parseDiscrepancyFilter({ from: 'ayer', register: '1; DROP', state: 'maybe' })).toEqual({ state: 'pending' });
  });

  it('puts days typed backwards in order instead of failing', () => {
    expect(parseDiscrepancyFilter({ from: '2026-12-31', to: '2026-12-01' })).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('flagged sales view', () => {
  it('offers one option per register that has flagged sales, by name', () => {
    expect(registerOptions([sale(REGISTER_B, 'Mostrador'), sale(REGISTER_A, 'Bodega'), sale(REGISTER_B, 'Mostrador')])).toEqual([
      { id: REGISTER_A, name: 'Bodega' },
      { id: REGISTER_B, name: 'Mostrador' },
    ]);
  });

  it('shows the difference signed and the rule with its revision', () => {
    expect(formatDifference(6_000, 5_000)).toBe('+$10.00');
    expect(formatDifference(4_000, 5_000)).toBe('−$10.00');
    expect(formatDifference(5_000, 5_000)).toBe('$0.00');
    expect(describeRule({ ruleId: 'r', ruleRevision: 2, ruleName: '3x2 en brochas', discountCents: 5_000 })).toBe('3x2 en brochas · versión 2');
    expect(describeRule({ ruleId: 'r', ruleRevision: null, ruleName: null, discountCents: 1 })).toBe('Promoción que ya no existe');
  });
});

describe('flagged sales calls', () => {
  const config = { coreApiUrl: new URL('http://core:8080') } as PanelConfig;

  it('sends only the filters given and reviews with the note', async () => {
    const seen: Request[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      seen.push(new Request(url, init));
      return Response.json([]);
    }) as unknown as typeof fetch;
    const api = createPromotionsApi(config, 'owner-token', fetcher);

    await api.listDiscrepancies({ from: '2026-12-01', registerId: REGISTER_A, state: 'pending' });
    await api.reviewDiscrepancy('d-1', 'Mayoreo');

    expect(seen[0]?.url).toBe(`http://core:8080/promotions/discrepancies?from=2026-12-01&registerId=${REGISTER_A}&state=pending`);
    expect(seen[1]?.method).toBe('POST');
    expect(seen[1]?.url).toBe('http://core:8080/promotions/discrepancies/d-1/review');
    expect(await seen[1]?.json()).toEqual({ note: 'Mayoreo' });
  });
});
