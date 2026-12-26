import type { PanelConfig } from '../config';
import { createCoreCaller } from '../catalog/core-api';
import type { ProductPage } from '../catalog/types';
import { analyticsServiceHeaders } from './service-identity';
import type {
  AnalyticsFailure,
  AnalyticsResult,
  RawAbcReport,
  RawComboOutcomes,
  RawComboReport,
  RawForecastOutcomes,
  RawDemandForecast,
  RawModelHealth,
  RawPromotionOutcomes,
  RawSlowMoverReport,
} from './types';

const REQUEST_TIMEOUT_MS = 30_000;
/** Explaining rows may call the Claude API, so it gets more time (ADR 0120). */
const EXPLAIN_TIMEOUT_MS = 60_000;
/** Slow movers explained per visit; the service caps the money it spends per day (ADR 0120). */
export const EXPLAIN_LIMIT = 20;
/** Catalog pages read to name the products: 30 × 100 covers the store's catalog with room to grow. */
const NAME_PAGES = 30;
const NAME_PAGE_SIZE = 100;

const DETAIL_REASONS: Record<string, AnalyticsFailure> = {
  no_forecast: 'not_trained',
  no_history: 'no_history',
  combos_not_configured: 'no_source',
  outcomes_not_configured: 'no_source',
  forecast_not_configured: 'not_trained',
  owner_only: 'forbidden',
  // FastAPI's own 404 of a route it does not have: a service older than F5-09 (ADR 0143).
  'Not Found': 'not_deployed',
};

const MESSAGES: Record<AnalyticsFailure, string> = {
  not_configured: 'El servicio de analítica no está configurado en este panel.',
  no_source: 'La analítica todavía no puede leer los tickets de venta: falta configurar su fuente de datos.',
  not_trained: 'Tu negocio todavía no tiene un pronóstico: el primer entrenamiento corre cada semana.',
  no_history: 'Todavía no hay ventas suficientes para este análisis.',
  forbidden: 'Solo el dueño puede ver el análisis de su negocio.',
  not_deployed: 'El servicio de analítica todavía no mide los resultados: falta desplegar su versión nueva.',
  unavailable: 'El servicio de analítica no responde. Intenta de nuevo en un momento.',
};

/** A client of the analytics endpoints with the token of one request. Server-side only. */
export interface AnalyticsApi {
  demandForecast(): Promise<AnalyticsResult<RawDemandForecast>>;
  modelHealth(): Promise<AnalyticsResult<RawModelHealth>>;
  abcClassification(metric: 'gross_profit' | 'revenue'): Promise<AnalyticsResult<RawAbcReport>>;
  slowMovers(): Promise<AnalyticsResult<RawSlowMoverReport>>;
  /**
   * Combos bought together, none below the owner's minimum margin; those with an unknown cost come flagged.
   *
   * @param minMarginBasisPoints - The minimum margin the owner stored in the core (1500 is 15 %).
   */
  combos(minMarginBasisPoints: number): Promise<AnalyticsResult<RawComboReport>>;
  /** How every published forecast did on the weeks that closed since (F5-09, ADR 0143). */
  forecastOutcomes(): Promise<AnalyticsResult<RawForecastOutcomes>>;
  /**
   * Whether the combos suggested on a day kept selling together afterwards.
   *
   * @param suggestedOn - The day the combos were suggested, `YYYY-MM-DD`.
   * @param minMarginBasisPoints - The minimum margin they were suggested with.
   */
  comboOutcomes(suggestedOn: string, minMarginBasisPoints: number): Promise<AnalyticsResult<RawComboOutcomes>>;
  /** What each promotion did to the sales and margin of its products. */
  promotionOutcomes(): Promise<AnalyticsResult<RawPromotionOutcomes>>;
}

/**
 * Builds the failure of a call from its HTTP status and `detail`.
 *
 * @param status - HTTP status, or `0` when the service did not answer.
 * @param detail - `detail` of the FastAPI answer, if any.
 * @returns The failure with a message the owner can read.
 */
export function analyticsFailure(status: number, detail: string | null): Extract<AnalyticsResult<never>, { ok: false }> {
  const reason: AnalyticsFailure =
    (detail ? DETAIL_REASONS[detail] : undefined) ?? (status === 403 ? 'forbidden' : 'unavailable');
  return { ok: false, status, reason, message: MESSAGES[reason] };
}

/**
 * Creates the client. The tenant is never sent: the service takes it from the token, through the core's `GET /me`.
 *
 * @param config - Panel settings; without `analyticsApiUrl` every call answers `not_configured`.
 * @param accessToken - Access token of the owner's session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createAnalyticsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): AnalyticsApi {
  async function call<T>(path: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<AnalyticsResult<T>> {
    if (!config.analyticsApiUrl) {
      return { ok: false, status: 503, reason: 'not_configured', message: MESSAGES.not_configured };
    }
    try {
      const serviceHeaders = await analyticsServiceHeaders(config, fetcher);
      const response = await fetcher(new URL(path, config.analyticsApiUrl), {
        headers: { ...serviceHeaders, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = (await response.json().catch(() => null)) as (T & { detail?: unknown }) | null;
      if (!response.ok || body === null) {
        const detail = typeof body?.detail === 'string' ? body.detail : null;
        return analyticsFailure(response.ok ? 502 : response.status, detail);
      }
      return { ok: true, data: body };
    } catch {
      return analyticsFailure(0, null);
    }
  }

  return {
    demandForecast: () => call<RawDemandForecast>('/demand-forecast'),
    modelHealth: () => call<RawModelHealth>('/model-health'),
    abcClassification: (metric) => call<RawAbcReport>(`/abc-classification?metric=${metric}`),
    slowMovers: () => call<RawSlowMoverReport>(`/slow-movers?explain=true&explain_limit=${EXPLAIN_LIMIT}`, EXPLAIN_TIMEOUT_MS),
    combos: (minMarginBasisPoints) =>
      call<RawComboReport>(`/combos?min_margin_bp=${Math.trunc(minMarginBasisPoints)}&include_unknown_cost=true`),
    forecastOutcomes: () => call<RawForecastOutcomes>('/outcomes/forecasts?limit=1'),
    comboOutcomes: (suggestedOn, minMarginBasisPoints) =>
      call<RawComboOutcomes>(
        `/outcomes/combos?suggested_on=${encodeURIComponent(suggestedOn)}&min_margin_bp=${Math.trunc(minMarginBasisPoints)}`,
      ),
    promotionOutcomes: () => call<RawPromotionOutcomes>('/outcomes/promotions'),
  };
}

/**
 * Reads the names of the owner's products from the core's catalog, page by page, in parallel after the first.
 *
 * @param config - Panel settings.
 * @param accessToken - Access token of the owner's session.
 * @param fetcher - HTTP client; tests pass a fake.
 * @returns Names by product id; empty when the core does not answer, so the screen still shows the analysis.
 */
export async function readProductNames(
  config: PanelConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, string>> {
  const call = createCoreCaller(config, accessToken, fetcher);
  const pageOf = (page: number) => call<ProductPage>(`/products?page=${page}&size=${NAME_PAGE_SIZE}`);
  const names = new Map<string, string>();
  const first = await pageOf(0);
  if (!first.ok) {
    return names;
  }
  const pages = Math.min(NAME_PAGES, Math.ceil(first.data.total / NAME_PAGE_SIZE));
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => pageOf(index + 1)));
  for (const result of [first, ...rest]) {
    if (result.ok) {
      for (const product of result.data.items) {
        names.set(product.id, product.name);
      }
    }
  }
  return names;
}
