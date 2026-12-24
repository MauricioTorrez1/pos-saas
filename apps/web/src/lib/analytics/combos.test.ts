import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { createAnalyticsApi } from './analytics-api';
import { toComboRows } from './mapping';
import { basisPointsToPercentText, formatBasisPoints, parsePercentToBasisPoints } from './margin';
import { createPricingSettingsApi, readMinMargin } from './pricing-settings-api';
import type { RawComboRow } from './types';

const PIPE = '0193a000-0000-7000-8000-000000000011';
const TAPE = '0193a000-0000-7000-8000-000000000012';
const BRUSH = '0193a000-0000-7000-8000-000000000013';
const names = new Map([
  [PIPE, 'Tubo PVC 1/2'],
  [TAPE, 'Cinta teflón'],
  [BRUSH, 'Brocha 2"'],
]);

const config = {
  analyticsApiUrl: new URL('http://analytics:8000'),
  coreApiUrl: new URL('http://core:8080'),
} as PanelConfig;

function combo(overrides: Partial<RawComboRow>): RawComboRow {
  return {
    product_a: PIPE,
    product_b: TAPE,
    baskets_together: 12,
    baskets_a: 20,
    baskets_b: 15,
    support: 0.015,
    confidence_a_to_b: 0.6,
    confidence_b_to_a: 0.8,
    lift: 4.25,
    price_a_cents: 4_310,
    price_b_cents: 1_293,
    combo_price_cents: 5_603,
    combo_cost_cents: 3_900,
    margin_status: 'ok',
    margin_bp: 3_039,
    min_price_cents: 4_589,
    max_discount_cents: 1_014,
    max_discount_bp: 1_809,
    ...overrides,
  };
}

describe('minimum margin text', () => {
  it('reads a percentage into whole basis points without floats', () => {
    expect(parsePercentToBasisPoints('15')).toBe(1_500);
    expect(parsePercentToBasisPoints(' 17.5 % ')).toBe(1_750);
    expect(parsePercentToBasisPoints('12,25')).toBe(1_225);
    expect(parsePercentToBasisPoints('0')).toBe(0);
    expect(parsePercentToBasisPoints('90')).toBe(9_000);
    // 0.29 would be 28.999… as a float; digit by digit it is exact.
    expect(parsePercentToBasisPoints('0.29')).toBe(29);
  });

  it('refuses anything that is not a margin between 0 and 90 with two decimals', () => {
    for (const text of ['', '90.01', '91', '-5', '15.125', 'quince', '1e1', '100']) {
      expect(parsePercentToBasisPoints(text)).toBeNull();
    }
  });

  it('writes basis points without trailing zeros', () => {
    expect(formatBasisPoints(1_500)).toBe('15 %');
    expect(formatBasisPoints(1_750)).toBe('17.5 %');
    expect(formatBasisPoints(1_234)).toBe('12.34 %');
    expect(formatBasisPoints(5)).toBe('0.05 %');
    expect(formatBasisPoints(-250)).toBe('-2.5 %');
    expect(basisPointsToPercentText(1_750)).toBe('17.5');
  });
});

describe('combo cards', () => {
  it('explains support, confidence and lift in plain Spanish with the price before VAT and the lowest price', () => {
    const [view] = toComboRows([combo({})], names, 800);

    expect(view).toMatchObject({
      first: { name: 'Tubo PVC 1/2', price: '$43.10' },
      second: { name: 'Cinta teflón', price: '$12.93' },
      together: 'Se compraron juntos en 12 tickets (1.5 % de tus 800 tickets).',
      // The stronger direction: 80 % of the tickets with tape held the pipe.
      confidence: 'De los tickets con Cinta teflón, el 80.0 % también llevó Tubo PVC 1/2.',
      lift: 'Se compran juntos 4.3 veces más de lo que daría la casualidad.',
      price: '$56.03',
      margin: '30.39 %',
      minPrice: '$45.89',
      maxDiscount: '$10.14 (18.09 %)',
      unknownCost: false,
    });
  });

  it('puts the combos without cost last and never shows a margin for them', () => {
    const unknown = combo({
      product_a: BRUSH,
      lift: 9,
      combo_cost_cents: null,
      margin_status: 'unknown_cost',
      margin_bp: null,
      min_price_cents: null,
      max_discount_cents: null,
      max_discount_bp: null,
    });

    const views = toComboRows([unknown, combo({})], names, 800);

    expect(views.map((view) => view.unknownCost)).toEqual([false, true]);
    expect(views[1]).toMatchObject({ first: { name: 'Brocha 2"' }, margin: null, minPrice: null, maxDiscount: null });
  });

  it('says one ticket in the singular', () => {
    expect(toComboRows([combo({ baskets_together: 1 })], names, 0)[0]?.together).toBe('Se compraron juntos en 1 ticket.');
  });
});

describe('combos and the stored margin', () => {
  it('asks the analytics service with the stored margin and the combos without cost flagged', async () => {
    let url = '';
    const fetcher = (async (target: URL) => {
      url = target.toString();
      return Response.json({ summary: {}, combos: [] });
    }) as unknown as typeof fetch;

    await createAnalyticsApi(config, 'owner-token', fetcher).combos(2_250);

    expect(url).toBe('http://analytics:8000/combos?min_margin_bp=2250&include_unknown_cost=true');
  });

  it('tells a service without a ticket source apart from one that is not configured in the panel', async () => {
    const fetcher = (async () => Response.json({ detail: 'combos_not_configured' }, { status: 503 })) as unknown as typeof fetch;

    const missingSource = await createAnalyticsApi(config, 't', fetcher).combos(1_500);
    const missingUrl = await createAnalyticsApi({ ...config, analyticsApiUrl: null }, 't', fetcher).combos(1_500);

    expect(missingSource).toMatchObject({ ok: false, reason: 'no_source' });
    expect(missingUrl).toMatchObject({ ok: false, reason: 'not_configured' });
  });

  it('reads and changes the margin in the core with the session token', async () => {
    const seen: Request[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      seen.push(new Request(url, init));
      return Response.json({ minMarginBasisPoints: 2_000 });
    }) as unknown as typeof fetch;
    const api = createPricingSettingsApi(config, 'owner-token', fetcher);

    await expect(readMinMargin(api)).resolves.toEqual({ basisPoints: 2_000, stored: true });
    await api.change(2_000);

    expect(seen[0]?.url).toBe('http://core:8080/pricing/settings');
    expect(seen[1]?.method).toBe('PUT');
    expect(await seen[1]?.text()).toBe('{"minMarginBasisPoints":2000}');
    expect(seen[1]?.headers.get('authorization')).toBe('Bearer owner-token');
  });

  it('falls back to 15 % when the core does not answer', async () => {
    const fetcher = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;

    await expect(readMinMargin(createPricingSettingsApi(config, 't', fetcher))).resolves.toEqual({
      basisPoints: 1_500,
      stored: false,
    });
  });
});
