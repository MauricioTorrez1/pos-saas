import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { analyticsFailure, createAnalyticsApi } from './analytics-api';
import {
  comboSuggestionDay,
  formatRatio,
  formatSignedCents,
  toComboOutcomes,
  toForecastAccuracy,
  toPromotionOutcomes,
} from './outcomes';
import { loadOutcomes } from './outcomes-loader';
import type { PricingSettingsApi } from './pricing-settings-api';
import type { RawComboOutcomes, RawForecastOutcomes, RawPromotionOutcomes } from './types';

const DRILL = '0193a000-0000-7000-8000-000000000001';
const BIT = '0193a000-0000-7000-8000-000000000002';
const RULE = '0193a000-0000-7000-8000-0000000000a1';

const forecastOutcomes: RawForecastOutcomes = {
  summary: {
    published_versions: 3,
    scored_versions: 2,
    versions_waiting_for_a_closed_week: 1,
    wape: 0.25,
    naive_wape: 0.4,
    wape_vs_naive: 0.625,
    trend: 'improving',
  },
  versions: [
    { model_version: 'v1', trained_at: null, first_week: '2026-11-30', horizon_weeks: 2, product_weeks_scored: 6, wape: 0.45, naive_wape: 0.4, wape_vs_naive: 1.125 },
    { model_version: 'v2', trained_at: null, first_week: '2026-12-07', horizon_weeks: 2, product_weeks_scored: 6, wape: 0.2, naive_wape: 0.4, wape_vs_naive: 0.5 },
  ],
};

const comboOutcomes: RawComboOutcomes = {
  summary: {
    suggested_on: '2026-11-27',
    follow_window: { start: '2026-11-27', end: '2026-12-25', days: 28 },
    window_complete: true,
    suggested_pairs: 1,
    by_status: { held: 1, weakened: 0, vanished: 0, too_few_tickets: 0 },
    held_share: 1,
  },
  pairs: [{ rank: 1, product_a: DRILL, product_b: BIT, suggested_lift: 2.5, realized_lift: 2.1, status: 'held' }],
};

const promotionOutcomes: RawPromotionOutcomes = {
  summary: { status: 'ok', message: null, rules: 1 },
  rules: [
    {
      rule_id: RULE,
      status: 'measured',
      start: '2026-12-01',
      end: '2026-12-08',
      days: 7,
      products: 1,
      promoted_sales: 12,
      pre_revenue_cents: 100_000,
      promo_revenue_cents: 130_000,
      adjusted_revenue_uplift: 0.2,
      pre_margin_cents: 30_000,
      promo_margin_cents: 27_550,
      margin_change_cents: -2_450,
    },
  ],
};

describe('outcome figures', () => {
  it('shows ratios as percentages and margin changes as signed whole cents', () => {
    expect(formatRatio(0.1234)).toBe('12.3 %');
    expect(formatRatio(0.2, true)).toBe('+20.0 %');
    expect(formatRatio(-0.05, true)).toBe('-5.0 %');
    expect(formatRatio(null)).toBe('—');
    expect(formatSignedCents(-2_450)).toBe('−$24.50');
    expect(formatSignedCents(1_000)).toBe('+$10.00');
    expect(formatSignedCents(null)).toBe('Sin costo');
  });

  it('turns WAPE into accuracy per version and says whether it beat repeating last week', () => {
    const view = toForecastAccuracy(forecastOutcomes);

    expect(view.trend).toBe('Mejorando');
    expect(view.accuracy).toBe(0.75);
    expect(view.waiting).toBe(1);
    expect(view.rows.map((row) => [row.version, row.beatsNaive])).toEqual([
      ['v1', false],
      ['v2', true],
    ]);
  });

  it('names the combos and counts every outcome', () => {
    const view = toComboOutcomes(comboOutcomes, new Map([[DRILL, 'Taladro']]));

    expect(view.rows[0]).toMatchObject({ pair: 'Taladro + Producto sin nombre', label: 'Se sostuvo' });
    expect(view.counts.map((count) => count.count)).toEqual([1, 0, 0, 0]);
  });

  it('names the promotions after the core and an archived one as such', () => {
    expect(toPromotionOutcomes(promotionOutcomes, new Map([[RULE, '10% en taladros']]))[0]).toMatchObject({
      name: '10% en taladros',
      status: 'Medida',
      marginChangeCents: -2_450,
    });
    expect(toPromotionOutcomes(promotionOutcomes, new Map())[0]?.name).toBe('Promoción archivada');
  });

  it('measures the combos suggested one follow window ago unless the owner picked an earlier day', () => {
    expect(comboSuggestionDay('2026-12-25', '')).toBe('2026-11-27');
    expect(comboSuggestionDay('2026-12-25', '2026-10-01')).toBe('2026-10-01');
    expect(comboSuggestionDay('2026-12-25', '2027-01-01')).toBe('2026-11-27');
    expect(comboSuggestionDay('2026-12-25', 'ayer')).toBe('2026-11-27');
  });
});

describe('outcome calls', () => {
  const config = { analyticsApiUrl: new URL('http://analytics:8000'), coreApiUrl: new URL('http://core:8080') } as PanelConfig;

  it('asks for the combos of the suggestion day with the owner margin', async () => {
    const seen: string[] = [];
    const fetcher = (async (url: URL) => {
      seen.push(url.toString());
      return Response.json(comboOutcomes);
    }) as unknown as typeof fetch;

    await createAnalyticsApi(config, 't', fetcher).comboOutcomes('2026-11-27', 1500);

    expect(seen).toEqual(['http://analytics:8000/outcomes/combos?suggested_on=2026-11-27&min_margin_bp=1500']);
  });

  it('treats a service that predates the outcomes as not deployed yet, not as an outage', () => {
    expect(analyticsFailure(404, 'Not Found')).toMatchObject({ reason: 'not_deployed' });
    expect(analyticsFailure(503, 'outcomes_not_configured')).toMatchObject({ reason: 'no_source' });
    expect(analyticsFailure(503, 'forecast_not_configured')).toMatchObject({ reason: 'not_trained' });
  });

  it('loads every part on its own: no promotion data yet does not hide the forecast', async () => {
    const pricing = { read: async () => ({ ok: true, data: { minMarginBasisPoints: 2000 } }) } as unknown as PricingSettingsApi;
    const asked: string[] = [];
    const api = {
      forecastOutcomes: async () => ({ ok: true as const, data: forecastOutcomes }),
      comboOutcomes: async (day: string, margin: number) => {
        asked.push(`${day}/${margin}`);
        return analyticsFailure(404, 'no_history');
      },
      promotionOutcomes: async () => ({
        ok: true as const,
        data: { summary: { status: 'no_promotion_data' as const, message: 'Todavía no.', rules: 0 }, rules: [] },
      }),
    };
    const promotions = { list: async () => ({ ok: true as const, data: [] }) };

    const parts = await loadOutcomes(api, Promise.resolve(new Map()), pricing, promotions, '', '2026-12-25');

    expect(parts.forecast).toMatchObject({ ok: true, accuracy: 0.75 });
    expect(parts.combos).toMatchObject({ ok: false, reason: 'no_history' });
    expect(parts.promotions).toEqual({ ok: true, rows: [], noData: 'Todavía no.' });
    expect(asked).toEqual(['2026-11-27/2000']);
  });
});
