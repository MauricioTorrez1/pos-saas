/**
 * Shapes of the analytics service answers (snake_case, as FastAPI sends them) and of the views the «Análisis» screen
 * draws. Money is always whole cents; quantities travel in thousandths with their three-decimal text.
 */

/** Explanation in Spanish of one row (F5-07, ADR 0120). */
export interface RawExplanation {
  reason_code: string;
  text: string;
  post: string | null;
  source: 'model' | 'template';
}

export interface RawForecastWeek {
  week_start: string;
  quantity_milli: number;
  quantity: string;
  low_milli: number | null;
  high_milli: number | null;
}

export interface RawProductForecast {
  product_id: string;
  unit: string;
  segment: string;
  method: string;
  weeks: RawForecastWeek[];
}

/** Body of `GET /demand-forecast` (F5-10, ADR 0114). */
export interface RawDemandForecast {
  tenant_id: string;
  model_version: string;
  trained_at: string;
  first_week: string;
  horizon_weeks: number;
  insufficient_history: boolean;
  products: RawProductForecast[];
}

export interface RawSegmentHealth {
  segment: string;
  products: number;
  champion: string;
  reason: string;
  baseline_method: string;
  baseline_wape: number | null;
  challenger_wape: number | null;
}

/** Body of `GET /model-health`, read from the forecast `metadata.json` (ADR 0114, ADR 0124). */
export interface RawModelHealth {
  tenant_id: string;
  model_version: string;
  trained_at: string;
  history_weeks: number;
  min_history_weeks: number;
  insufficient_history: boolean;
  products: number;
  segments: RawSegmentHealth[];
}

export interface RawAbcRow {
  product_id: string;
  unit: string;
  abc_class: 'A' | 'B' | 'C' | null;
  xyz_class: 'X' | 'Y' | 'Z' | null;
  metric_share_pct: number | null;
  revenue_cents: number;
  gross_profit_cents: number | null;
  sold: string;
  stock: string;
  turnover: number | null;
  days_of_inventory: number | null;
  flags: string[];
}

export interface RawAbcClassCount {
  products: number;
  metric_cents: number;
}

/** Body of `GET /abc-classification` (F5-11, ADR 0116). */
export interface RawAbcReport {
  summary: {
    as_of: string;
    window: { start: string; end: string; days: number };
    metric: 'gross_profit' | 'revenue';
    products: number;
    abc: { A: RawAbcClassCount; B: RawAbcClassCount; C: RawAbcClassCount; unclassified: number };
    cost_coverage: {
      products_without_cost: number;
      revenue_cents: number;
      revenue_without_cost_cents: number;
      revenue_without_cost_pct: number;
    };
    turnover: { turnover: number | null; days_of_inventory: number | null };
  };
  products: RawAbcRow[];
}

export interface RawSlowMoverRow {
  product_id: string;
  unit: string;
  reason_code: 'never_sold' | 'no_sale_in_window';
  window_days: number;
  stock: string;
  tied_up_cents: number | null;
  last_sale_day: string | null;
  days_since_last_sale: number | null;
  flags: string[];
  explanation?: RawExplanation | null;
}

/** Body of `GET /slow-movers` (F5-03, ADR 0116). */
export interface RawSlowMoverReport {
  summary: {
    as_of: string;
    history_days: number;
    slow_movers: number;
    tied_up_cents: number;
    without_cost: number;
    excluded: { too_new: number; discontinued: number };
  };
  products: RawSlowMoverRow[];
}

/** Outcome of a call to the analytics service: the body, or a message the owner can read. */
export type AnalyticsResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; reason: AnalyticsFailure; message: string };

/** Why a call failed, so the screen can show an empty state instead of an error when it is just early. */
export type AnalyticsFailure = 'not_configured' | 'not_trained' | 'no_history' | 'forbidden' | 'unavailable';

/** One row of the forecast table. */
export interface ForecastRow {
  productId: string;
  name: string;
  unitLabel: string;
  method: string;
  /** Expected quantity per week, as text with the unit, in week order. */
  weeks: { weekStart: string; quantity: string; range: string | null }[];
  /** Sum of the horizon, as text. */
  total: string;
}

/** The champion and the baseline of one segment, as the health card shows them. */
export interface SegmentHealthView {
  segment: string;
  products: number;
  champion: string;
  championIsBaseline: boolean;
  reason: string;
  baseline: string;
  baselineWape: string;
  challengerWape: string;
}

/** The «Salud del modelo» card. */
export interface ModelHealthView {
  trainedAt: string;
  modelVersion: string;
  historyWeeks: number;
  minHistoryWeeks: number;
  insufficientHistory: boolean;
  products: number;
  segments: SegmentHealthView[];
}

/** One row of the ABC table. */
export interface AbcRowView {
  productId: string;
  name: string;
  abcClass: string;
  share: string;
  revenue: string;
  grossProfit: string;
  sold: string;
  turnover: string;
  missingCost: boolean;
}

/** One row of the slow-mover table. */
export interface SlowMoverView {
  productId: string;
  name: string;
  reason: string;
  stock: string;
  tiedUp: string;
  missingCost: boolean;
  explanation: string | null;
  explanationByModel: boolean;
}
