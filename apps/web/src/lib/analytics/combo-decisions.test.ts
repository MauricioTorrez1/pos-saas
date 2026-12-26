import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { formatCents } from '../invoicing/messages';
import {
  addDays,
  businessToday,
  centsToPesosText,
  createComboDecisionsApi,
  decisionFailureMessage,
  pairKey,
  pairStates,
  readSuggestionParams,
  suggestionQuery,
  type ComboDecision,
} from './combo-decisions';

const PIPE = '0193a000-0000-7000-8000-000000000011';
const TAPE = '0193a000-0000-7000-8000-000000000012';
const config = { coreApiUrl: new URL('http://core:8080') } as PanelConfig;
const suggestion = { suggestedOn: '2026-12-24', lift: 4.25, attachRate: 0.8, basketsTogether: 12 };

function decision(overrides: Partial<ComboDecision>): ComboDecision {
  return {
    id: '0193a000-0000-7000-8000-0000000000d1',
    productIds: [PIPE, TAPE],
    decision: 'approved',
    ruleId: '0193a000-0000-7000-8000-0000000000d1',
    ruleRemoved: false,
    suggestion,
    bundlePriceCents: 5_000,
    marginBp: 2_200,
    validFrom: '2026-12-24',
    validUntil: null,
    dismissedUntil: null,
    decidedAt: '2026-12-24T18:00:00Z',
    ...overrides,
  };
}

describe('pairStates', () => {
  it('marks an approved pair while its rule exists and forgets it once removed', () => {
    expect(pairStates([decision({})], '2026-12-25').get(pairKey(TAPE, PIPE))).toEqual({
      kind: 'approved',
      ruleId: '0193a000-0000-7000-8000-0000000000d1',
    });
    expect(pairStates([decision({ ruleRemoved: true })], '2026-12-25').size).toBe(0);
  });

  it('hides a dismissed pair through its last day and only the newest decision counts', () => {
    const dismissed = decision({ decision: 'dismissed', ruleId: null, bundlePriceCents: null, dismissedUntil: '2027-01-22', decidedAt: '2026-12-25T10:00:00Z' });
    expect(pairStates([dismissed], '2027-01-22').get(pairKey(PIPE, TAPE))).toEqual({ kind: 'dismissed', until: '2027-01-22' });
    expect(pairStates([dismissed], '2027-01-23').size).toBe(0);
    // An approval made after the dismissal wins.
    const later = decision({ id: '0193a000-0000-7000-8000-0000000000d2', ruleId: 'r2', decidedAt: '2026-12-26T10:00:00Z' });
    expect(pairStates([dismissed, later], '2026-12-26').get(pairKey(PIPE, TAPE))?.kind).toBe('approved');
  });
});

describe('suggestion links', () => {
  it('carries the pair and what the analysis expected, and refuses anything else', () => {
    const query = Object.fromEntries(new URLSearchParams(suggestionQuery([PIPE, TAPE], suggestion)));
    expect(readSuggestionParams(query)).toEqual({ productIds: [PIPE, TAPE], suggestion });
    expect(readSuggestionParams({ ...query, b: PIPE })).toBeNull();
    expect(readSuggestionParams({ ...query, attach: '1.5' })).toBeNull();
    expect(readSuggestionParams({ ...query, baskets: '0' })).toBeNull();
    expect(readSuggestionParams({ ...query, on: 'ayer' })).toBeNull();
  });
});

describe('dates and money', () => {
  it('uses the business day and adds days across months', () => {
    expect(businessToday(new Date('2026-12-26T03:00:00Z'))).toBe('2026-12-25');
    expect(addDays('2026-12-25', 29)).toBe('2027-01-23');
    expect(centsToPesosText(12_005)).toBe('120.05');
  });
});

describe('createComboDecisionsApi', () => {
  it('sends the approval with its UUIDv7 and the suggestion to the core', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(decision({})), { status: 201, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const api = createComboDecisionsApi(config, 'token', fetcher);

    const result = await api.approve({ id: 'x', productIds: [PIPE, TAPE], bundlePriceCents: 5_000, validFrom: '2026-12-24', validUntil: null, suggestion });
    await api.quote([PIPE, TAPE]);

    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe('http://core:8080/promotions/combos/approvals');
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({ bundlePriceCents: 5_000, suggestion: { suggestedOn: '2026-12-24' } });
    expect(calls[1]?.url).toBe(`http://core:8080/promotions/combos/quote?products=${PIPE},${TAPE}`);
  });
});

describe('decisionFailureMessage', () => {
  it('names the lowest allowed price when the margin is broken', () => {
    const failure = { ok: false as const, status: 422, detail: null, problem: { code: 'below_minimum_margin', lowestPriceCents: 4_589 } };
    expect(decisionFailureMessage(failure, formatCents)).toContain(formatCents(4_589));
    expect(decisionFailureMessage({ ...failure, problem: { code: 'unknown_cost' } }, formatCents)).toContain('falta el costo');
    expect(decisionFailureMessage({ ...failure, status: 403, problem: {} }, formatCents)).toContain('Solo el dueño');
  });
});
