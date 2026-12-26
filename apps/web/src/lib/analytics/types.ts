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

export interface RawComboRow {
  product_a: string;
  product_b: string;
  baskets_together: number;
  baskets_a: number;
  baskets_b: number;
  support: number;
  confidence_a_to_b: number;
  confidence_b_to_a: number;
  lift: number;
  price_a_cents: number;
  price_b_cents: number;
  combo_price_cents: number;
  combo_cost_cents: number | null;
  margin_status: 'ok' | 'below_minimum' | 'unknown_cost';
  margin_bp: number | null;
  min_price_cents: number | null;
  max_discount_cents: number | null;
  max_discount_bp: number | null;
}

/** Body of `GET /combos` (F5-04, F5-06, ADR 0134). */
export interface RawComboReport {
  summary: {
    window: { start: string; end: string; days: number };
    thresholds: { min_baskets_together: number; min_confidence: number; min_lift: number; min_margin_bp: number };
    baskets: number;
    multi_product_baskets: number;
    associated_pairs: number;
    combos: number;
    left_out: { below_minimum: number; unknown_cost: number };
    flagged_unknown_cost: number;
  };
  combos: RawComboRow[];
}

/** Outcome of a call to the analytics service: the body, or a message the owner can read. */
export type AnalyticsResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; reason: AnalyticsFailure; message: string };

/** Why a call failed, so the screen can show an empty state instead of an error when it is just early. */
export type AnalyticsFailure =
  | 'not_configured'
  | 'no_source'
  | 'not_trained'
  | 'no_history'
  | 'forbidden'
  | 'not_deployed'
  | 'unavailable';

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

/** One product of a combo, with the link where its cost is captured. */
export interface ComboProductView {
  productId: string;
  name: string;
  /** Price of one unit before VAT, as the business actually charged it. */
  price: string;
}

/** One suggested combo, every figure already in plain Spanish. */
export interface ComboView {
  key: string;
  first: ComboProductView;
  second: ComboProductView;
  /** «Se compraron juntos en 12 tickets (1.5 % de tus tickets).» */
  together: string;
  /** «De los tickets con A, el 60 % también llevó B.» — the stronger direction. */
  confidence: string;
  /** «Se compran juntos 4.2 veces más de lo que daría la casualidad.» */
  lift: string;
  /** Sum of both prices before VAT. */
  price: string;
  /** Margin of that price, or `null` when a cost is unknown. */
  margin: string | null;
  /** Lowest price that keeps the owner's margin, or `null` when a cost is unknown. */
  minPrice: string | null;
  /** Most the owner could take off, in money and in percent, or `null` when a cost is unknown. */
  maxDiscount: string | null;
  unknownCost: boolean;
  /** What the analysis measured, sent with an approval or a dismissal so F5-09 can compare (ADR 0149). */
  measured: { lift: number; attachRate: number; basketsTogether: number };
}

/** One scored version of the forecast in `GET /outcomes/forecasts` (F5-09, ADR 0143). Ratios, never money. */
export interface RawForecastVersionOutcome {
  model_version: string;
  trained_at: string | null;
  first_week: string;
  horizon_weeks: number | null;
  product_weeks_scored: number;
  wape: number | null;
  naive_wape: number | null;
  wape_vs_naive: number | null;
}

/** Body of `GET /outcomes/forecasts`. */
export interface RawForecastOutcomes {
  summary: {
    published_versions: number;
    scored_versions: number;
    versions_waiting_for_a_closed_week: number;
    wape: number | null;
    naive_wape: number | null;
    wape_vs_naive: number | null;
    trend: 'improving' | 'steady' | 'worsening' | 'not_enough_versions';
  };
  versions: RawForecastVersionOutcome[];
}

export type ComboOutcomeStatus = 'held' | 'weakened' | 'vanished' | 'too_few_tickets';

/** One suggested pair in `GET /outcomes/combos`. */
export interface RawComboOutcome {
  rank: number;
  product_a: string;
  product_b: string;
  suggested_lift: number;
  realized_lift: number | null;
  status: ComboOutcomeStatus;
}

/** Body of `GET /outcomes/combos`. */
export interface RawComboOutcomes {
  summary: {
    suggested_on: string;
    follow_window: { start: string; end: string; days: number };
    window_complete: boolean;
    suggested_pairs: number;
    by_status: Record<ComboOutcomeStatus, number>;
    held_share: number | null;
  };
  pairs: RawComboOutcome[];
}

/** One rule in `GET /outcomes/promotions`. Revenue and margin in whole cents. */
export interface RawPromotionOutcome {
  rule_id: string;
  status: 'measured' | 'running' | 'no_baseline';
  start: string;
  end: string;
  days: number;
  products: number;
  promoted_sales: number;
  pre_revenue_cents: number;
  promo_revenue_cents: number;
  adjusted_revenue_uplift: number | null;
  pre_margin_cents: number | null;
  promo_margin_cents: number | null;
  margin_change_cents: number | null;
}

/** Body of `GET /outcomes/promotions`; `no_promotion_data` while the sales do not say which rule priced them. */
export interface RawPromotionOutcomes {
  summary: { status: 'ok' | 'no_promotions' | 'no_promotion_data'; message: string | null; rules: number };
  rules: RawPromotionOutcome[];
}
