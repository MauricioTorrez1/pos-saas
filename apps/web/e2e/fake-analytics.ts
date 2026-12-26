/**
 * The analytics endpoints of the «Análisis» screen, faked for the Playwright tests: `/model-health`,
 * `/demand-forecast`, `/abc-classification` and `/slow-movers`. Every figure is invented.
 *
 * The scenario `short_history` mirrors the store today (4 weeks, baselines only, no slow movers yet); `ready` has a
 * longer history, a challenger that won a segment and slow movers with explanations; `untrained` answers 404.
 * `/combos` gives one combo with a known cost, whose margin (30.09 %) passes or not the margin asked, and one without
 * cost. The core's `/pricing/settings` lives here too, because only the combos read it.
 *
 * `/outcomes/*` (F5-09): `ready` has two scored forecasts, a combo that held and promotions without data yet;
 * `short_history` has no forecast and no tickets to suggest from; `old_service` answers FastAPI's 404 of a service
 * older than F5-09.
 */
import type { IncomingMessage } from 'node:http';
import { putProduct } from './fake-core.ts';

export type AnalyticsScenario = 'short_history' | 'ready' | 'untrained' | 'old_service';

const DRILL = '0193a000-0000-7000-8000-000000000001';
const GLUE = '0193a000-0000-7000-8000-000000000002';
const CABLE = '0193a000-0000-7000-8000-000000000003';

/** Puts the products the fake analysis talks about in the fake catalog, so the screen can name them. */
export function seedAnalyticsCatalog(): void {
  putProduct(DRILL, 'Taladro percutor 1/2', 'piece');
  putProduct(GLUE, 'Pegamento blanco 1 L', 'liter');
  putProduct(CABLE, 'Cable calibre 12', 'meter');
}

/** The minimum margin the fake core stores, in basis points. */
let minMarginBp = 1_500;

/** Forgets the stored minimum margin. */
export function resetAnalytics(): void {
  minMarginBp = 1_500;
}

interface AnalyticsIo {
  role: string | null;
  tenantId: string;
  scenario: AnalyticsScenario;
  send: (status: number, body?: unknown) => void;
}

function week(start: string, milli: number, range: boolean) {
  return {
    week_start: start,
    quantity_milli: milli,
    quantity: `${Math.trunc(milli / 1000)}.${String(milli % 1000).padStart(3, '0')}`,
    low_milli: range ? Math.max(0, milli - 1000) : null,
    high_milli: range ? milli + 1000 : null,
  };
}

function health(tenantId: string, ready: boolean) {
  return {
    tenant_id: tenantId,
    model_version: ready ? '20261221-20261222T060000Z' : '20261221-20261222T060000Z',
    trained_at: '2026-12-22T06:00:00+00:00',
    history_weeks: ready ? 30 : 4,
    min_history_weeks: 12,
    insufficient_history: !ready,
    products: 3,
    segments: ready
      ? [
          { segment: 'smooth', products: 2, champion: 'challenger', reason: 'challenger_beats_baseline', baseline_method: 'moving_average_4', baseline_wape: 0.4210, challenger_wape: 0.3104 },
          { segment: 'intermittent', products: 1, champion: 'croston', reason: 'baseline_not_beaten', baseline_method: 'croston', baseline_wape: 0.5, challenger_wape: 0.55 },
        ]
      : [
          { segment: 'smooth', products: 2, champion: 'moving_average_4', reason: 'insufficient_history', baseline_method: 'moving_average_4', baseline_wape: null, challenger_wape: null },
          { segment: 'intermittent', products: 1, champion: 'croston', reason: 'insufficient_history', baseline_method: 'croston', baseline_wape: null, challenger_wape: null },
        ],
  };
}

function forecast(tenantId: string, ready: boolean) {
  const weeks = ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11'];
  return {
    tenant_id: tenantId,
    model_version: '20261221-20261222T060000Z',
    trained_at: '2026-12-22T06:00:00+00:00',
    first_week: weeks[0],
    horizon_weeks: weeks.length,
    insufficient_history: !ready,
    segments: [],
    products: [
      { product_id: GLUE, unit: 'liter', segment: 'smooth', method: ready ? 'challenger' : 'moving_average_4', weeks: weeks.map((day) => week(day, 3500, ready)) },
      { product_id: CABLE, unit: 'meter', segment: 'smooth', method: ready ? 'challenger' : 'moving_average_4', weeks: weeks.map((day) => week(day, 12_250, ready)) },
      { product_id: DRILL, unit: 'piece', segment: 'intermittent', method: 'croston', weeks: weeks.map((day) => week(day, 500, false)) },
    ],
  };
}

function abc(url: URL) {
  const byRevenue = url.searchParams.get('metric') === 'revenue';
  const row = (id: string, unit: string, cls: string | null, share: number | null, revenue: number, profit: number | null, flags: string[]) => ({
    product_id: id, unit, abc_class: cls, xyz_class: null, metric_share_pct: share, revenue_cents: revenue,
    cogs_cents: profit === null ? null : revenue - profit, gross_profit_cents: profit, sold_milli: 10_000, sold: '10.000',
    stock_milli: 5000, stock: '5.000', unit_cost_e6: profit === null ? null : 1, stock_value_cents: null,
    average_inventory_cents: null, turnover: profit === null ? null : 1.25, days_of_inventory: null, weekly_cv: null, flags,
  });
  return {
    summary: {
      as_of: '2026-12-24',
      window: { start: '2026-09-25', end: '2026-12-23', days: 90 },
      history_start: '2026-11-25',
      metric: byRevenue ? 'revenue' : 'gross_profit',
      products: 3,
      abc: byRevenue
        ? { A: { products: 2, metric_cents: 1_980_000 }, B: { products: 1, metric_cents: 120_000 }, C: { products: 0, metric_cents: 0 }, unclassified: 0 }
        : { A: { products: 1, metric_cents: 300_000 }, B: { products: 1, metric_cents: 40_000 }, C: { products: 0, metric_cents: 0 }, unclassified: 1 },
      xyz: { weeks: 4, insufficient_history: true, X: 0, Y: 0, Z: 0, unclassified: 3 },
      cost_coverage: { products_without_cost: 1, revenue_cents: 2_100_000, revenue_without_cost_cents: 705_600, revenue_without_cost_pct: 33.6 },
      turnover: { cogs_cents: 1_000_000, average_inventory_cents: 2_560_000, turnover: 0.39, days_of_inventory: 78 },
    },
    products: byRevenue
      ? [row(CABLE, 'meter', 'A', 61.9, 1_300_000, 250_000, []), row(GLUE, 'liter', 'A', 33.6, 705_600, null, ['missing_cost']), row(DRILL, 'piece', 'B', 4.5, 94_400, 40_000, [])]
      : [row(CABLE, 'meter', 'A', 86.2, 1_300_000, 250_000, []), row(DRILL, 'piece', 'B', 13.8, 94_400, 40_000, []), row(GLUE, 'liter', null, null, 705_600, null, ['missing_cost'])],
  };
}

function slowMovers(ready: boolean, url: URL) {
  const explain = url.searchParams.get('explain') === 'true';
  const products = ready
    ? [
        {
          product_id: DRILL, unit: 'piece', reason_code: 'no_sale_in_window', window_days: 90, stock_milli: 4000, stock: '4.000',
          unit_cost_e6: 625_000_000, tied_up_cents: 250_000, last_sale_day: '2026-09-01', days_since_last_sale: 112,
          first_seen_day: '2026-05-01', days_known: 237, flags: [],
          explanation: explain
            ? { reason_code: 'no_sale_in_window', text: 'El Taladro percutor 1/2 lleva 112 días sin venderse y tiene $2,500.00 parados. Prueba ponerlo en oferta.', post: null, source: 'template', model: null, fallback_reason: 'no_api_key', cached: false, facts: {} }
            : undefined,
        },
      ]
    : [];
  return {
    summary: {
      as_of: '2026-12-24', history_start: ready ? '2026-05-01' : '2026-11-25', history_days: ready ? 237 : 29,
      windows: {}, slow_movers: products.length, tied_up_cents: ready ? 250_000 : 0, without_cost: 0,
      excluded: { too_new: ready ? 0 : 1174, discontinued: 0 },
    },
    products,
  };
}

/** One combo row with the margin math of the service: whole cents and basis points (ADR 0134). */
function comboRow(productA: string, productB: string, priceA: number, priceB: number, cost: number | null, min: number) {
  const price = priceA + priceB;
  const margin = cost === null ? null : Math.floor(((price - cost) * 10_000) / price);
  const lowest = cost === null ? null : Math.ceil((cost * 10_000) / (10_000 - min));
  const status = margin === null ? 'unknown_cost' : margin >= min ? 'ok' : 'below_minimum';
  return {
    product_a: productA, product_b: productB, baskets_together: 10, baskets_a: 15, baskets_b: 12, support: 0.025,
    confidence_a_to_b: 0.6, confidence_b_to_a: 0.75, lift: 5, price_a_cents: priceA, cost_a_cents: null, price_b_cents: priceB,
    cost_b_cents: null, combo_price_cents: price, combo_cost_cents: cost, margin_status: status, margin_bp: margin,
    min_price_cents: lowest, max_discount_cents: lowest === null ? null : price - lowest,
    max_discount_bp: lowest === null ? null : Math.floor(((price - lowest) * 10_000) / price),
  };
}

function combos(tenantId: string, url: URL) {
  const min = Number(url.searchParams.get('min_margin_bp') ?? 1_500);
  const flagged = url.searchParams.get('include_unknown_cost') === 'true';
  const rows = [comboRow(DRILL, CABLE, 50_000, 1_500, 36_000, min), comboRow(GLUE, CABLE, 7_056, 1_500, null, min)];
  const shown = rows.filter((row) => row.margin_status === 'ok' || (flagged && row.margin_status === 'unknown_cost'));
  const count = (status: string) => rows.filter((row) => row.margin_status === status).length;
  return {
    summary: {
      tenant_id: tenantId,
      window: { start: '2026-06-27', end: '2026-12-24', days: 180 },
      thresholds: { min_baskets_together: 5, min_confidence: 0.1, min_lift: 1.2, min_margin_bp: min },
      baskets: 400, multi_product_baskets: 120, pairs_counted: 30, associated_pairs: 2, combos: shown.length,
      left_out: { below_minimum: count('below_minimum'), unknown_cost: flagged ? 0 : count('unknown_cost') },
      flagged_unknown_cost: flagged ? count('unknown_cost') : 0,
    },
    combos: shown,
  };
}

/**
 * Answers the core's `GET` and `PUT /pricing/settings`: only the owner, between 0 and 9000 basis points (ADR 0136).
 *
 * @returns `true` when it answered.
 */
export async function handlePricingSettings(
  request: IncomingMessage,
  url: URL,
  io: Pick<AnalyticsIo, 'role' | 'send'> & { readBody: () => Promise<string> },
): Promise<boolean> {
  if (url.pathname !== '/pricing/settings' || (request.method !== 'GET' && request.method !== 'PUT')) {
    return false;
  }
  if (io.role === null) {
    io.send(401);
  } else if (io.role !== 'owner') {
    io.send(403);
  } else if (request.method === 'GET') {
    io.send(200, { minMarginBasisPoints: minMarginBp });
  } else {
    const { minMarginBasisPoints } = JSON.parse(await io.readBody()) as { minMarginBasisPoints?: unknown };
    if (!Number.isInteger(minMarginBasisPoints) || (minMarginBasisPoints as number) < 0 || (minMarginBasisPoints as number) > 9_000) {
      io.send(422, { code: 'invalid_setting' });
    } else {
      minMarginBp = minMarginBasisPoints as number;
      io.send(200, { minMarginBasisPoints: minMarginBp });
    }
  }
  return true;
}

/**
 * Answers the analytics endpoints of the «Análisis» screen, or says the path is not one of them.
 *
 * @returns `true` when it answered.
 */
export function handleAnalytics(request: IncomingMessage, url: URL, io: AnalyticsIo): boolean {
  const paths = ['/model-health', '/demand-forecast', '/abc-classification', '/slow-movers', '/combos'];
  const outcomePaths = ['/outcomes/forecasts', '/outcomes/combos', '/outcomes/promotions'];
  if (request.method !== 'GET' || ![...paths, ...outcomePaths].includes(url.pathname)) {
    return false;
  }
  if (io.role === null) {
    io.send(401, { detail: 'invalid_token' });
    return true;
  }
  if (io.role !== 'owner') {
    io.send(403, { detail: 'owner_only' });
    return true;
  }
  const ready = io.scenario === 'ready';
  if (url.pathname.startsWith('/outcomes/')) {
    outcomes(io, url, ready);
    return true;
  }
  if (io.scenario === 'untrained' && (url.pathname === '/model-health' || url.pathname === '/demand-forecast')) {
    io.send(404, { detail: 'no_forecast' });
  } else if (url.pathname === '/model-health') {
    io.send(200, health(io.tenantId, ready));
  } else if (url.pathname === '/demand-forecast') {
    io.send(200, forecast(io.tenantId, ready));
  } else if (url.pathname === '/combos') {
    io.send(200, combos(io.tenantId, url));
  } else if (url.pathname === '/abc-classification') {
    io.send(200, abc(url));
  } else {
    io.send(200, slowMovers(ready, url));
  }
  return true;
}

/** The outcome endpoints (F5-09, ADR 0143) of the scenario. */
function outcomes(io: AnalyticsIo, url: URL, ready: boolean): void {
  if (io.scenario === 'old_service') {
    io.send(404, { detail: 'Not Found' });
  } else if (url.pathname === '/outcomes/forecasts') {
    if (!ready) {
      io.send(404, { detail: 'no_forecast' });
      return;
    }
    io.send(200, {
      summary: {
        published_versions: 2,
        scored_versions: 2,
        versions_waiting_for_a_closed_week: 0,
        wape: 0.3,
        naive_wape: 0.45,
        wape_vs_naive: 0.6667,
        trend: 'improving',
      },
      versions: [
        { model_version: '20261207-20261208T060000Z', trained_at: null, first_week: '2026-12-07', horizon_weeks: 2, product_weeks_scored: 6, wape: 0.4, naive_wape: 0.45, wape_vs_naive: 0.8889 },
        { model_version: '20261214-20261215T060000Z', trained_at: null, first_week: '2026-12-14', horizon_weeks: 2, product_weeks_scored: 6, wape: 0.2, naive_wape: 0.45, wape_vs_naive: 0.4444 },
      ],
      products: [],
    });
  } else if (url.pathname === '/outcomes/combos') {
    if (!ready) {
      io.send(404, { detail: 'no_history' });
      return;
    }
    const suggestedOn = url.searchParams.get('suggested_on') ?? '';
    io.send(200, {
      summary: {
        suggested_on: suggestedOn,
        follow_window: { start: suggestedOn, end: suggestedOn, days: 28 },
        window_complete: true,
        suggested_pairs: 1,
        by_status: { held: 1, weakened: 0, vanished: 0, too_few_tickets: 0 },
        held_share: 1,
      },
      pairs: [{ rank: 1, product_a: DRILL, product_b: GLUE, suggested_lift: 2.5, realized_lift: 2.25, status: 'held' }],
    });
  } else {
    io.send(200, {
      summary: {
        status: 'no_promotion_data',
        message: 'Las ventas todavía no dicen qué promoción se aplicó en cada renglón.',
        expected_table: 'sale_line_promotion',
        rules: 0,
      },
      rules: [],
      products: [],
    });
  }
}
