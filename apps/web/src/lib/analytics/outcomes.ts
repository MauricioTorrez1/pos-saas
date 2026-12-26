import { formatCents } from '@pos-saas/money';
import type { NameLookup } from './mapping';
import type {
  ComboOutcomeStatus,
  RawComboOutcomes,
  RawForecastOutcomes,
  RawPromotionOutcome,
  RawPromotionOutcomes,
} from './types';

/** Days after a suggestion that the combos are followed for; the service's default window (ADR 0143). */
export const COMBO_FOLLOW_DAYS = 28;

const TREND_LABELS: Record<RawForecastOutcomes['summary']['trend'], string> = {
  improving: 'Mejorando',
  steady: 'Estable',
  worsening: 'Empeorando',
  not_enough_versions: 'Aún sin tendencia',
};

/** The Spanish label of each combo outcome, in the order the screen lists them. */
export const COMBO_STATUS_LABELS: Record<ComboOutcomeStatus, string> = {
  held: 'Se sostuvo',
  weakened: 'Se debilitó',
  vanished: 'Desapareció',
  too_few_tickets: 'Faltan tickets',
};

const PROMOTION_STATUS_LABELS: Record<RawPromotionOutcome['status'], string> = {
  measured: 'Medida',
  running: 'En curso',
  no_baseline: 'Sin días previos para comparar',
};

/**
 * A ratio as a percentage with one decimal, for display only: the ratios come from the service, never money.
 *
 * @param ratio - For example `0.123`, or `null` when unknown.
 * @param signed - Whether to show `+` on a gain.
 */
export function formatRatio(ratio: number | null, signed = false): string {
  if (ratio === null || !Number.isFinite(ratio)) {
    return '—';
  }
  const percent = (Math.round(ratio * 1000) / 10).toFixed(1);
  return `${signed && ratio > 0 ? '+' : ''}${percent} %`;
}

/**
 * Whole cents with their sign, for changes of margin.
 *
 * @param cents - An integer, or `null` when unknown (a product without cost).
 */
export function formatSignedCents(cents: number | null): string {
  if (cents === null) {
    return 'Sin costo';
  }
  return cents < 0 ? `−${formatCents(-cents)}` : `${cents > 0 ? '+' : ''}${formatCents(cents)}`;
}

/** One version of the forecast as the accuracy history shows it. */
export interface ForecastAccuracyRow {
  version: string;
  firstWeek: string;
  weeksScored: number;
  /** 1 − WAPE: the share of what sold that the forecast got right. */
  accuracy: number | null;
  naiveAccuracy: number | null;
  beatsNaive: boolean | null;
}

/**
 * The accuracy of every scored forecast, oldest first, and the trend of the latest.
 *
 * @param report - Body of `GET /outcomes/forecasts`.
 */
export function toForecastAccuracy(report: RawForecastOutcomes): {
  rows: ForecastAccuracyRow[];
  trend: string;
  accuracy: number | null;
  waiting: number;
} {
  const accuracy = (wape: number | null) => (wape === null ? null : 1 - wape);
  return {
    rows: report.versions.map((version) => ({
      version: version.model_version,
      firstWeek: version.first_week,
      weeksScored: version.product_weeks_scored,
      accuracy: accuracy(version.wape),
      naiveAccuracy: accuracy(version.naive_wape),
      beatsNaive: version.wape_vs_naive === null ? null : version.wape_vs_naive < 1,
    })),
    trend: TREND_LABELS[report.summary.trend],
    accuracy: accuracy(report.summary.wape),
    waiting: report.summary.versions_waiting_for_a_closed_week,
  };
}

/** One suggested pair with its outcome. */
export interface ComboOutcomeRow {
  rank: number;
  pair: string;
  suggestedLift: number;
  realizedLift: number | null;
  status: ComboOutcomeStatus;
  label: string;
}

/**
 * The combos of a suggestion day with what became of them.
 *
 * @param report - Body of `GET /outcomes/combos`.
 * @param names - Product names from the core's catalog.
 */
export function toComboOutcomes(report: RawComboOutcomes, names: NameLookup): {
  rows: ComboOutcomeRow[];
  counts: { status: ComboOutcomeStatus; label: string; count: number }[];
} {
  const name = (id: string) => names.get(id) ?? 'Producto sin nombre';
  return {
    rows: report.pairs.map((pair) => ({
      rank: pair.rank,
      pair: `${name(pair.product_a)} + ${name(pair.product_b)}`,
      suggestedLift: pair.suggested_lift,
      realizedLift: pair.realized_lift,
      status: pair.status,
      label: COMBO_STATUS_LABELS[pair.status],
    })),
    counts: (Object.keys(COMBO_STATUS_LABELS) as ComboOutcomeStatus[]).map((status) => ({
      status,
      label: COMBO_STATUS_LABELS[status],
      count: report.summary.by_status[status] ?? 0,
    })),
  };
}

/** One promotion with its effect. Money in whole cents. */
export interface PromotionOutcomeRow {
  ruleId: string;
  name: string;
  period: string;
  status: string;
  promotedSales: number;
  revenueCents: number;
  uplift: number | null;
  marginChangeCents: number | null;
}

/**
 * What each promotion did, latest first, named after the rules of the core.
 *
 * @param report - Body of `GET /outcomes/promotions`.
 * @param ruleNames - Names of the rules by id; an archived rule is named as such.
 */
export function toPromotionOutcomes(report: RawPromotionOutcomes, ruleNames: ReadonlyMap<string, string>): PromotionOutcomeRow[] {
  return report.rules.map((rule) => ({
    ruleId: rule.rule_id,
    name: ruleNames.get(rule.rule_id) ?? 'Promoción archivada',
    period: `${rule.start} – ${rule.end} (${rule.days} días)`,
    status: PROMOTION_STATUS_LABELS[rule.status],
    promotedSales: rule.promoted_sales,
    revenueCents: rule.promo_revenue_cents,
    uplift: rule.adjusted_revenue_uplift,
    marginChangeCents: rule.margin_change_cents,
  }));
}

/**
 * The day whose suggested combos are measured: one follow window before today, so the window is complete.
 *
 * @param today - The business day, `YYYY-MM-DD`.
 * @param requested - A day the owner chose in the address, if valid and before today.
 */
export function comboSuggestionDay(today: string, requested: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(requested) && requested < today) {
    return requested;
  }
  const day = new Date(`${today}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - COMBO_FOLLOW_DAYS);
  return day.toISOString().slice(0, 10);
}
