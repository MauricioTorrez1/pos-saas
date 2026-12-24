import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { analyticsFailure, createAnalyticsApi, readProductNames } from './analytics-api';
import {
  formatMilli,
  formatWape,
  productName,
  toAbcRows,
  toForecastRows,
  toModelHealth,
  toSlowMoverRows,
} from './mapping';
import type { RawAbcRow, RawDemandForecast, RawModelHealth, RawSlowMoverRow } from './types';

const DRILL = '0193a000-0000-7000-8000-000000000001';
const GLUE = '0193a000-0000-7000-8000-000000000002';
const names = new Map([
  [DRILL, 'Taladro percutor'],
  [GLUE, 'Pegamento blanco'],
]);

const forecast: RawDemandForecast = {
  tenant_id: 'tenant-a',
  model_version: '20261221-20261222T060000Z',
  trained_at: '2026-12-22T06:00:00+00:00',
  first_week: '2026-12-21',
  horizon_weeks: 2,
  insufficient_history: true,
  products: [
    {
      product_id: GLUE,
      unit: 'liter',
      segment: 'smooth',
      method: 'moving_average_4',
      weeks: [
        { week_start: '2026-12-21', quantity_milli: 1500, quantity: '1.500', low_milli: 500, high_milli: 2500 },
        { week_start: '2026-12-28', quantity_milli: 1500, quantity: '1.500', low_milli: null, high_milli: null },
      ],
    },
    {
      product_id: DRILL,
      unit: 'piece',
      segment: 'intermittent',
      method: 'croston',
      weeks: [
        { week_start: '2026-12-21', quantity_milli: 12_500, quantity: '12.500', low_milli: null, high_milli: null },
        { week_start: '2026-12-28', quantity_milli: 7, quantity: '0.007', low_milli: null, high_milli: null },
      ],
    },
  ],
};

describe('quantities and errors', () => {
  it('writes thousandths with three decimals and no floats', () => {
    expect(formatMilli(0)).toBe('0.000');
    expect(formatMilli(12_507)).toBe('12.507');
    expect(formatMilli(7)).toBe('0.007');
    expect(formatMilli(-1500)).toBe('-1.500');
  });

  it('writes the WAPE as a percentage, or says it was not measured', () => {
    expect(formatWape(0.3104)).toBe('31.0 %');
    expect(formatWape(null)).toBe('Sin medir');
  });

  it('names an unknown product by the start of its id', () => {
    expect(productName(new Map(), DRILL)).toBe('Producto 0193a000');
  });
});

describe('forecast rows', () => {
  it('puts the busiest product first, with the total of the horizon and its unit', () => {
    const rows = toForecastRows(forecast, names, '');

    expect(rows.map((row) => row.name)).toEqual(['Taladro percutor', 'Pegamento blanco']);
    expect(rows[0]?.total).toBe('12.507 pza');
    expect(rows[0]?.method).toBe('Croston (venta esporádica)');
    expect(rows[1]?.weeks[0]).toEqual({ weekStart: '21 dic', quantity: '1.500', range: '0.500 a 2.500' });
    expect(rows[1]?.weeks[1]?.range).toBeNull();
  });

  it('finds a product by name in any case and without accents', () => {
    expect(toForecastRows(forecast, names, 'PEGAMENTO').map((row) => row.productId)).toEqual([GLUE]);
    expect(toForecastRows(forecast, new Map([[DRILL, 'Pistola de silicón']]), 'silicon')).toHaveLength(1);
    expect(toForecastRows(forecast, names, 'martillo')).toEqual([]);
  });
});

describe('model health', () => {
  const health: RawModelHealth = {
    tenant_id: 'tenant-a',
    model_version: '20261221-20261222T060000Z',
    trained_at: '2026-12-22T06:00:00+00:00',
    history_weeks: 4,
    min_history_weeks: 12,
    insufficient_history: true,
    products: 2,
    segments: [
      {
        segment: 'smooth',
        products: 1,
        champion: 'moving_average_4',
        reason: 'insufficient_history',
        baseline_method: 'moving_average_4',
        baseline_wape: null,
        challenger_wape: null,
      },
      {
        segment: 'lumpy',
        products: 1,
        champion: 'challenger',
        reason: 'challenger_beats_baseline',
        baseline_method: 'tsb',
        baseline_wape: 0.62,
        challenger_wape: 0.41,
      },
    ],
  };

  it('shows the champion against the baseline in Spanish, with the training in Mexico City time', () => {
    const view = toModelHealth(health);

    expect(view.insufficientHistory).toBe(true);
    expect(view.historyWeeks).toBe(4);
    expect(view.trainedAt).toMatch(/^22 de diciembre de 2026/);
    expect(view.segments[0]).toMatchObject({
      segment: 'Venta pareja',
      champion: 'Promedio de 4 semanas',
      championIsBaseline: true,
      reason: 'Aún no hay historia suficiente para entrenar el modelo.',
      baselineWape: 'Sin medir',
    });
    expect(view.segments[1]).toMatchObject({
      champion: 'Modelo de aprendizaje',
      championIsBaseline: false,
      baseline: 'TSB (venta esporádica)',
      baselineWape: '62.0 %',
      challengerWape: '41.0 %',
    });
  });
});

describe('ABC and slow-mover rows', () => {
  it('formats money as MXN from whole cents and marks products without cost', () => {
    const row: RawAbcRow = {
      product_id: GLUE,
      unit: 'liter',
      abc_class: null,
      xyz_class: null,
      metric_share_pct: null,
      revenue_cents: 123_456_789,
      gross_profit_cents: null,
      sold: '3.250',
      stock: '1.000',
      turnover: null,
      days_of_inventory: null,
      flags: ['missing_cost'],
    };

    const [view] = toAbcRows([row, { ...row, abc_class: 'A', metric_share_pct: 41.257, gross_profit_cents: 5, turnover: 1.5, flags: [] }], names);

    expect(view).toMatchObject({
      name: 'Pegamento blanco',
      abcClass: 'Sin clase',
      share: '—',
      revenue: '$1,234,567.89',
      grossProfit: 'Sin costo',
      sold: '3.250 L',
      missingCost: true,
    });
    expect(toAbcRows([{ ...row, abc_class: 'A', metric_share_pct: 41.257, gross_profit_cents: 5, turnover: 1.5, flags: [] }], names)[0]).toMatchObject({
      abcClass: 'A',
      share: '41.26 %',
      grossProfit: '$0.05',
      turnover: '1.50',
      missingCost: false,
    });
  });

  it('keeps the reason and the Spanish explanation of a slow mover', () => {
    const row: RawSlowMoverRow = {
      product_id: DRILL,
      unit: 'piece',
      reason_code: 'no_sale_in_window',
      window_days: 90,
      stock: '4.000',
      tied_up_cents: 250_000,
      last_sale_day: '2026-09-01',
      days_since_last_sale: 112,
      flags: [],
      explanation: { reason_code: 'no_sale_in_window', text: 'Lleva 112 días sin venderse.', post: null, source: 'model' },
    };

    const [view, never] = toSlowMoverRows(
      [row, { ...row, product_id: GLUE, reason_code: 'never_sold', tied_up_cents: null, flags: ['missing_cost'], explanation: null }],
      names,
    );

    expect(view).toMatchObject({
      reason: 'Sin venta en la ventana: 112 días sin venderse',
      stock: '4.000 pza',
      tiedUp: '$2,500.00',
      explanation: 'Lleva 112 días sin venderse.',
      explanationByModel: true,
    });
    expect(never).toMatchObject({ reason: 'Nunca se ha vendido (90 días o más)', tiedUp: 'Sin costo', missingCost: true, explanation: null });
  });
});

describe('analytics client', () => {
  const config = {
    analyticsApiUrl: new URL('http://analytics:8000'),
    coreApiUrl: new URL('http://core:8080'),
  } as PanelConfig;

  it('sends the session token and never a tenant', async () => {
    const seen: Request[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      seen.push(new Request(url, init));
      return Response.json(forecast);
    }) as unknown as typeof fetch;

    const result = await createAnalyticsApi(config, 'owner-token', fetcher).demandForecast();

    expect(result).toEqual({ ok: true, data: forecast });
    expect(seen[0]?.url).toBe('http://analytics:8000/demand-forecast');
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer owner-token');
  });

  it('asks for the explanations of the slow movers', async () => {
    let url = '';
    const fetcher = (async (target: URL) => {
      url = target.toString();
      return Response.json({ summary: {}, products: [] });
    }) as unknown as typeof fetch;

    await createAnalyticsApi(config, 'owner-token', fetcher).slowMovers();

    expect(url).toBe('http://analytics:8000/slow-movers?explain=true&explain_limit=20');
  });

  it('tells an untrained business apart from a failure', async () => {
    const fetcher = (async () => Response.json({ detail: 'no_forecast' }, { status: 404 })) as unknown as typeof fetch;

    const result = await createAnalyticsApi(config, 'owner-token', fetcher).modelHealth();

    expect(result).toMatchObject({ ok: false, status: 404, reason: 'not_trained' });
    expect(analyticsFailure(0, null).reason).toBe('unavailable');
    expect(analyticsFailure(403, 'owner_only').reason).toBe('forbidden');
  });

  it('answers not configured without calling anyone', async () => {
    const result = await createAnalyticsApi({ ...config, analyticsApiUrl: null }, 't', (() => {
      throw new Error('no call expected');
    }) as unknown as typeof fetch).abcClassification('revenue');

    expect(result).toMatchObject({ ok: false, reason: 'not_configured' });
  });

  it('turns a network error into unavailable', async () => {
    const fetcher = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;

    expect(await createAnalyticsApi(config, 't', fetcher).slowMovers()).toMatchObject({ ok: false, status: 0, reason: 'unavailable' });
  });

  it('reads every catalog page to name the products', async () => {
    const pages: string[] = [];
    const fetcher = (async (url: URL) => {
      pages.push(url.searchParams.get('page') ?? '');
      const page = Number(url.searchParams.get('page'));
      return Response.json({ items: [{ id: `p${page}`, name: `Producto ${page}` }], page, size: 100, total: 250 });
    }) as unknown as typeof fetch;

    const found = await readProductNames(config, 't', fetcher);

    expect(pages.sort()).toEqual(['0', '1', '2']);
    expect(found.get('p2')).toBe('Producto 2');
  });

  it('shows the analysis without names when the core does not answer', async () => {
    const fetcher = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;

    expect((await readProductNames(config, 't', fetcher)).size).toBe(0);
  });
});
