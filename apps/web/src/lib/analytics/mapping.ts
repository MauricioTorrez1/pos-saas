import { formatCents } from '../invoicing/messages';
import { formatBasisPoints } from './margin';
import type {
  AbcRowView,
  ComboView,
  ForecastRow,
  ModelHealthView,
  RawAbcRow,
  RawComboRow,
  RawDemandForecast,
  RawModelHealth,
  RawSlowMoverRow,
  SlowMoverView,
} from './types';

/** Product names by id; a product the catalog does not know gets a placeholder. */
export type NameLookup = ReadonlyMap<string, string>;

const UNIT_LABELS: Record<string, string> = { piece: 'pza', meter: 'm', kilogram: 'kg', liter: 'L' };

const METHOD_LABELS: Record<string, string> = {
  challenger: 'Modelo de aprendizaje',
  zero: 'Sin demanda',
  moving_average_4: 'Promedio de 4 semanas',
  moving_average_12: 'Promedio de 12 semanas',
  seasonal_naive: 'Misma semana anterior',
  croston: 'Croston (venta esporádica)',
  tsb: 'TSB (venta esporádica)',
};

const SEGMENT_LABELS: Record<string, string> = {
  no_demand: 'Sin venta',
  smooth: 'Venta pareja',
  erratic: 'Venta irregular',
  intermittent: 'Venta esporádica',
  lumpy: 'Esporádica y dispareja',
};

const REASON_LABELS: Record<string, string> = {
  challenger_beats_baseline: 'El modelo le ganó al método simple.',
  baseline_not_beaten: 'El modelo no le ganó al método simple.',
  insufficient_history: 'Aún no hay historia suficiente para entrenar el modelo.',
  challenger_not_trained: 'El modelo no se entrenó.',
  no_demand_in_backtest: 'No hubo venta en el periodo de prueba.',
  no_demand: 'Estos productos no se han vendido.',
};

const SLOW_REASONS: Record<string, string> = {
  never_sold: 'Nunca se ha vendido',
  no_sale_in_window: 'Sin venta en la ventana',
};

const DATE_FORMAT = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const DATE_TIME_FORMAT = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'America/Mexico_City',
});

/**
 * Writes thousandths as a quantity with three decimals, without floats.
 *
 * @param milli - A quantity in thousandths of the unit.
 * @returns For example `12.500` for 12,500.
 */
export function formatMilli(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const absolute = Math.abs(Math.trunc(milli));
  return `${sign}${Math.trunc(absolute / 1000)}.${String(absolute % 1000).padStart(3, '0')}`;
}

/**
 * Short Spanish label of a unit of measure.
 *
 * @param unit - `piece`, `meter`, `kilogram` or `liter`.
 * @returns `pza`, `m`, `kg` or `L`; the code itself for anything else.
 */
export function unitLabel(unit: string): string {
  return UNIT_LABELS[unit] ?? unit;
}

/**
 * Spanish name of a forecasting method.
 *
 * @param method - `challenger` or the name of a baseline.
 */
export function methodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method;
}

/**
 * Writes a WAPE (weighted absolute percentage error) as a percentage with one decimal.
 *
 * @param wape - The error as a fraction, for example `0.31`, or `null` when it was not measured.
 * @returns `31.0 %`, or `Sin medir`.
 */
export function formatWape(wape: number | null): string {
  return wape === null ? 'Sin medir' : `${(wape * 100).toFixed(1)} %`;
}

/**
 * Writes the moment of a training in Mexico City time.
 *
 * @param iso - ISO timestamp with zone.
 */
export function formatTrainedAt(iso: string): string {
  const moment = new Date(iso);
  return Number.isNaN(moment.getTime()) ? iso : DATE_TIME_FORMAT.format(moment);
}

/**
 * Writes a day (`AAAA-MM-DD`) as a short Spanish date, for example `5 ene`.
 *
 * @param day - ISO day.
 */
export function formatDay(day: string): string {
  const moment = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(moment.getTime()) ? day : DATE_FORMAT.format(moment).replace('.', '');
}

/**
 * Name of a product, or a recognizable placeholder when the catalog does not know it.
 *
 * @param names - Names by product id.
 * @param productId - The product.
 */
export function productName(names: NameLookup, productId: string): string {
  return names.get(productId) ?? `Producto ${productId.slice(0, 8)}`;
}

/** Folds case and accents so «Tornillo» matches «tornillo» and «Pegamento» matches «pégamento». */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * Turns the published forecast into table rows, filtered by a product search.
 *
 * @param forecast - Body of `GET /demand-forecast`.
 * @param names - Product names by id.
 * @param query - Words of the search; empty keeps every product.
 * @returns The rows, the busiest products first.
 */
export function toForecastRows(forecast: RawDemandForecast, names: NameLookup, query: string): ForecastRow[] {
  const wanted = fold(query);
  return forecast.products
    .map((product) => {
      const unit = unitLabel(product.unit);
      const totalMilli = product.weeks.reduce((sum, week) => sum + week.quantity_milli, 0);
      return {
        totalMilli,
        row: {
          productId: product.product_id,
          name: productName(names, product.product_id),
          unitLabel: unit,
          method: methodLabel(product.method),
          weeks: product.weeks.map((week) => ({
            weekStart: formatDay(week.week_start),
            quantity: formatMilli(week.quantity_milli),
            range:
              week.low_milli === null || week.high_milli === null
                ? null
                : `${formatMilli(week.low_milli)} a ${formatMilli(week.high_milli)}`,
          })),
          total: `${formatMilli(totalMilli)} ${unit}`,
        },
      };
    })
    .filter(({ row }) => !wanted || fold(row.name).includes(wanted) || row.productId.startsWith(wanted))
    .sort((left, right) => right.totalMilli - left.totalMilli || left.row.name.localeCompare(right.row.name, 'es'))
    .map(({ row }) => row);
}

/**
 * Turns the model metadata into the health card.
 *
 * @param health - Body of `GET /model-health`.
 */
export function toModelHealth(health: RawModelHealth): ModelHealthView {
  return {
    trainedAt: formatTrainedAt(health.trained_at),
    modelVersion: health.model_version,
    historyWeeks: health.history_weeks,
    minHistoryWeeks: health.min_history_weeks,
    insufficientHistory: health.insufficient_history,
    products: health.products,
    segments: health.segments.map((segment) => ({
      segment: SEGMENT_LABELS[segment.segment] ?? segment.segment,
      products: segment.products,
      champion: methodLabel(segment.champion),
      championIsBaseline: segment.champion !== 'challenger',
      reason: REASON_LABELS[segment.reason] ?? segment.reason,
      baseline: methodLabel(segment.baseline_method),
      baselineWape: formatWape(segment.baseline_wape),
      challengerWape: formatWape(segment.challenger_wape),
    })),
  };
}

/**
 * Turns the ABC rows into table rows.
 *
 * @param rows - `products` of `GET /abc-classification`.
 * @param names - Product names by id.
 */
export function toAbcRows(rows: RawAbcRow[], names: NameLookup): AbcRowView[] {
  return rows.map((row) => ({
    productId: row.product_id,
    name: productName(names, row.product_id),
    abcClass: row.abc_class ?? 'Sin clase',
    share: row.metric_share_pct === null ? '—' : `${row.metric_share_pct.toFixed(2)} %`,
    revenue: formatCents(row.revenue_cents),
    grossProfit: row.gross_profit_cents === null ? 'Sin costo' : formatCents(row.gross_profit_cents),
    sold: `${row.sold} ${unitLabel(row.unit)}`,
    turnover: row.turnover === null ? '—' : row.turnover.toFixed(2),
    missingCost: row.flags.includes('missing_cost'),
  }));
}

/**
 * Turns the slow movers into table rows, with their explanation when the service wrote one.
 *
 * @param rows - `products` of `GET /slow-movers`.
 * @param names - Product names by id.
 */
export function toSlowMoverRows(rows: RawSlowMoverRow[], names: NameLookup): SlowMoverView[] {
  return rows.map((row) => {
    const label = SLOW_REASONS[row.reason_code] ?? row.reason_code;
    const reason =
      row.reason_code === 'never_sold'
        ? `${label} (${row.window_days} días o más)`
        : `${label}: ${row.days_since_last_sale ?? row.window_days} días sin venderse`;
    return {
      productId: row.product_id,
      name: productName(names, row.product_id),
      reason,
      stock: `${row.stock} ${unitLabel(row.unit)}`,
      tiedUp: row.tied_up_cents === null ? 'Sin costo' : formatCents(row.tied_up_cents),
      missingCost: row.flags.includes('missing_cost'),
      explanation: row.explanation?.text ?? null,
      explanationByModel: row.explanation?.source === 'model',
    };
  });
}

/** A share between 0 and 1 as a percentage with one decimal, such as `0.153` → `15.3 %`. Not money. */
function formatShare(share: number): string {
  return `${(share * 100).toFixed(1)} %`;
}

/**
 * Turns the combos into cards whose figures read in plain Spanish: how often the pair shares a ticket (support), how
 * often one brings the other (confidence, the stronger direction) and how far above chance that is (lift).
 *
 * @param rows - `combos` of `GET /combos`; the ones with an unknown cost come flagged and go last.
 * @param names - Product names by id.
 * @param baskets - Tickets in the window, to say what share of them held the pair.
 */
export function toComboRows(rows: RawComboRow[], names: NameLookup, baskets: number): ComboView[] {
  const views = rows.map((row): ComboView => {
    const first = productName(names, row.product_a);
    const second = productName(names, row.product_b);
    const forward = row.confidence_a_to_b >= row.confidence_b_to_a;
    const [from, to, confidence] = forward
      ? [first, second, row.confidence_a_to_b]
      : [second, first, row.confidence_b_to_a];
    const unknownCost = row.margin_status === 'unknown_cost' || row.min_price_cents === null;
    return {
      key: `${row.product_a}:${row.product_b}`,
      first: { productId: row.product_a, name: first, price: formatCents(row.price_a_cents) },
      second: { productId: row.product_b, name: second, price: formatCents(row.price_b_cents) },
      together:
        `Se compraron juntos en ${row.baskets_together} ${row.baskets_together === 1 ? 'ticket' : 'tickets'}` +
        (baskets > 0 ? ` (${formatShare(row.support)} de tus ${baskets} tickets).` : '.'),
      confidence: `De los tickets con ${from}, el ${formatShare(confidence)} también llevó ${to}.`,
      lift: `Se compran juntos ${row.lift.toFixed(1)} veces más de lo que daría la casualidad.`,
      price: formatCents(row.combo_price_cents),
      margin: row.margin_bp === null ? null : formatBasisPoints(row.margin_bp),
      minPrice: unknownCost || row.min_price_cents === null ? null : formatCents(row.min_price_cents),
      maxDiscount:
        unknownCost || row.max_discount_cents === null || row.max_discount_bp === null
          ? null
          : `${formatCents(row.max_discount_cents)} (${formatBasisPoints(row.max_discount_bp)})`,
      unknownCost,
      measured: {
        lift: row.lift,
        attachRate: Math.max(row.confidence_a_to_b, row.confidence_b_to_a),
        basketsTogether: row.baskets_together,
      },
    };
  });
  return [...views.filter((view) => !view.unknownCost), ...views.filter((view) => view.unknownCost)];
}
