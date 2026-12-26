/**
 * The owner's decisions about suggested combos (F5-08, ADR 0146): the core prices a pair with today's catalog, turns an
 * approved combo into a `bundle_price` promotion rule after checking the minimum margin, and hides a dismissed one for
 * some days. Server-side only; only the owner holds `promotion.manage`.
 */
import type { PanelConfig } from '../config';
import { createCoreCaller, type CoreResult } from '../catalog/core-api';

/** What the analytics service expected of a pair, kept with the decision so F5-09 can compare (ADR 0143). */
export interface ComboSuggestion {
  /** The `as_of` of `/combos`: the end of its window, `YYYY-MM-DD`. */
  suggestedOn: string;
  lift: number;
  attachRate: number;
  basketsTogether: number;
}

/** `GET /promotions/combos/quote`. */
export interface ComboQuote {
  items: { productId: string; name: string; unitPriceCents: number; costKnown: boolean }[];
  /** Both bought apart, VAT included. */
  regularPriceCents: number;
  costCents: number | null;
  minMarginBp: number;
  lowestPriceCents: number | null;
  suggestedPriceCents: number | null;
  status: 'ok' | 'unknown_cost' | 'below_minimum';
}

/** One stored decision, newest first in the list. */
export interface ComboDecision {
  id: string;
  productIds: [string, string];
  decision: 'approved' | 'dismissed';
  ruleId: string | null;
  ruleRemoved: boolean;
  suggestion: ComboSuggestion;
  bundlePriceCents: number | null;
  marginBp: number | null;
  validFrom: string | null;
  validUntil: string | null;
  dismissedUntil: string | null;
  decidedAt: string;
}

/** What the combos tab does with a pair the owner already decided on. */
export type PairState = { kind: 'approved'; ruleId: string } | { kind: 'dismissed'; until: string };

/** The days a dismissed combo can stay hidden; the core accepts 1 to 365. */
export const DISMISS_DAYS = [30, 90, 180] as const;

/** How long a new combo promotion lasts unless the owner changes it. */
export const DEFAULT_VALIDITY_DAYS = 30;

/** The time zone of the business, which dates a suggestion and a promotion. */
const BUSINESS_TIME_ZONE = 'America/Mexico_City';

/** A client of `/promotions/combos` bound to one request's token. */
export interface ComboDecisionsApi {
  quote(productIds: readonly string[]): Promise<CoreResult<ComboQuote>>;
  list(): Promise<CoreResult<ComboDecision[]>>;
  approve(body: {
    id: string;
    productIds: readonly string[];
    bundlePriceCents: number;
    validFrom: string | null;
    validUntil: string | null;
    suggestion: ComboSuggestion;
  }): Promise<CoreResult<ComboDecision>>;
  dismiss(body: { id: string; productIds: readonly string[]; days: number; suggestion: ComboSuggestion }): Promise<CoreResult<ComboDecision>>;
}

/**
 * Creates the client.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the owner's session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createComboDecisionsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): ComboDecisionsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    quote: (productIds) => call<ComboQuote>(`/promotions/combos/quote?products=${productIds.map(encodeURIComponent).join(',')}`),
    list: () => call<ComboDecision[]>('/promotions/combos/decisions'),
    approve: (body) => call<ComboDecision>('/promotions/combos/approvals', { method: 'POST', body: JSON.stringify(body) }),
    dismiss: (body) => call<ComboDecision>('/promotions/combos/dismissals', { method: 'POST', body: JSON.stringify(body) }),
  };
}

/**
 * The key of a pair, the same whatever order its products come in.
 *
 * @param first - One product id.
 * @param second - The other.
 */
export function pairKey(first: string, second: string): string {
  return first < second ? `${first}:${second}` : `${second}:${first}`;
}

/**
 * Reads what the owner decided about each pair: the newest decision counts. An approval counts while its rule exists;
 * a dismissal while its last day has not passed.
 *
 * @param decisions - Every decision, in any order.
 * @param today - The business day, `YYYY-MM-DD`.
 * @returns The state of each decided pair, by {@link pairKey}.
 */
export function pairStates(decisions: readonly ComboDecision[], today: string): Map<string, PairState> {
  const newest = new Map<string, ComboDecision>();
  for (const decision of decisions) {
    const key = pairKey(decision.productIds[0], decision.productIds[1]);
    const seen = newest.get(key);
    if (!seen || decision.decidedAt > seen.decidedAt || (decision.decidedAt === seen.decidedAt && decision.id > seen.id)) {
      newest.set(key, decision);
    }
  }
  const states = new Map<string, PairState>();
  for (const [key, decision] of newest) {
    if (decision.decision === 'approved' && decision.ruleId && !decision.ruleRemoved) {
      states.set(key, { kind: 'approved', ruleId: decision.ruleId });
    } else if (decision.decision === 'dismissed' && decision.dismissedUntil && decision.dismissedUntil >= today) {
      states.set(key, { kind: 'dismissed', until: decision.dismissedUntil });
    }
  }
  return states;
}

/**
 * Today in the business's time zone.
 *
 * @param now - The moment; tests pass a fixed one.
 * @returns `YYYY-MM-DD`.
 */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * Adds days to a calendar day without time zones getting in the way.
 *
 * @param day - `YYYY-MM-DD`.
 * @param days - Days to add.
 */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Writes cents as pesos the owner can type back: `12345` is `123.45`.
 *
 * @param cents - A whole number of cents, not negative.
 */
export function centsToPesosText(cents: number): string {
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * Reads the suggestion the combos tab put in a link, refusing anything that is not what the analysis gives.
 *
 * @param params - The query of the approval page.
 * @returns The pair and the suggestion, or `null`.
 */
export function readSuggestionParams(params: Record<string, string | undefined>): { productIds: [string, string]; suggestion: ComboSuggestion } | null {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const { a, b, on, lift, attach, baskets } = params;
  const liftValue = Number(lift);
  const attachValue = Number(attach);
  const basketsValue = Number(baskets);
  const valid =
    !!a && !!b && uuid.test(a) && uuid.test(b) && a !== b && !!on && day.test(on) &&
    Number.isFinite(liftValue) && liftValue > 0 && Number.isFinite(attachValue) && attachValue >= 0 && attachValue <= 1 &&
    Number.isInteger(basketsValue) && basketsValue >= 1;
  return valid
    ? { productIds: [a, b], suggestion: { suggestedOn: on, lift: liftValue, attachRate: attachValue, basketsTogether: basketsValue } }
    : null;
}

/**
 * Builds the query that carries a suggestion from the combos tab to the approval page or the dismiss form.
 *
 * @param productIds - The pair.
 * @param suggestion - What the analysis expected.
 */
export function suggestionQuery(productIds: readonly [string, string], suggestion: ComboSuggestion): string {
  return new URLSearchParams({
    a: productIds[0],
    b: productIds[1],
    on: suggestion.suggestedOn,
    lift: String(suggestion.lift),
    attach: String(suggestion.attachRate),
    baskets: String(suggestion.basketsTogether),
  }).toString();
}

/**
 * Turns a refused decision into a sentence for the owner, using the `code` of the core.
 *
 * @param result - The failed call.
 * @param format - Writes cents as money.
 */
export function decisionFailureMessage(result: Extract<CoreResult<unknown>, { ok: false }>, format: (cents: number) => string): string {
  const code = typeof result.problem.code === 'string' ? result.problem.code : null;
  const lowest = typeof result.problem.lowestPriceCents === 'number' ? result.problem.lowestPriceCents : null;
  if (result.status === 403) {
    return 'Solo el dueño puede aprobar o descartar combos.';
  }
  switch (code) {
    case 'below_minimum_margin':
      return lowest === null
        ? 'Ese precio rompe tu margen mínimo y ningún descuento lo respeta con los costos de hoy.'
        : `Ese precio rompe tu margen mínimo. Lo más bajo que lo respeta con los costos de hoy es ${format(lowest)}.`;
    case 'unknown_cost':
      return 'A uno de los productos le falta el costo, así que no se sabe si el combo respeta tu margen. Captúralo en la caja.';
    case 'no_discount':
      return 'El precio del combo debe ser menor que comprar los dos productos por separado.';
    case 'combo_already_approved':
      return 'Este par ya es una promoción. Archívala en «Promociones» si quieres aprobarlo con otro precio.';
    case 'missing_price':
      return 'Uno de los productos todavía no tiene precio.';
    case 'unknown_product':
      return 'Uno de los productos ya no está activo en tu catálogo.';
    case 'invalid_validity':
      return 'La fecha final no puede ser anterior a la inicial.';
    case 'invalid_price':
      return 'Escribe el precio del combo en pesos, con dos decimales como máximo.';
    case 'decision_conflict':
      return 'Esta decisión ya se guardó con otros datos. Recarga la página.';
    default:
      return result.status === 0 ? 'No se pudo hablar con el servidor. Intenta de nuevo en un momento.' : 'No se pudo guardar. Intenta de nuevo en un momento.';
  }
}
