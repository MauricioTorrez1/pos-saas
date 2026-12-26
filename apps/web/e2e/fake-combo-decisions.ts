/**
 * The combo decisions of the core (`/promotions/combos/*`, F5-08, ADR 0149), in memory, for the Playwright tests. It
 * keeps the contract the panel relies on: only the owner, a quote with the lowest price that keeps the margin, a 422
 * `below_minimum_margin` with that price, the client's UUIDv7 as idempotency key and dismissals with their last day.
 * The real margin guard is tested by ComboMarginTest and ComboDecisionsTest in the core.
 */
import type { IncomingMessage } from 'node:http';
import type { CoreContext } from './fake-core.ts';

const DRILL = '0193a000-0000-7000-8000-000000000001';
const CABLE = '0193a000-0000-7000-8000-000000000003';
/** $580.00 + $17.40 with VAT, the $515.00 before VAT of the fake `/combos`. */
const REGULAR_CENTS = 59_740;
/** The cost of $360.00 over 85 %, with VAT, rounded up. */
const LOWEST_CENTS = 49_130;
const SUGGESTED_CENTS = 54_400;

const decisions = new Map<string, Record<string, unknown>>();

/** Forgets every decision. */
export function resetComboDecisions(): void {
  decisions.clear();
}

function addDays(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days - 1);
  return date.toISOString().slice(0, 10);
}

function quote(url: URL) {
  const products = (url.searchParams.get('products') ?? '').split(',');
  const known = products.includes(DRILL) && products.includes(CABLE);
  return {
    items: [
      { productId: DRILL, name: 'Taladro percutor 1/2', unitPriceCents: 58_000, costKnown: true },
      { productId: CABLE, name: 'Cable calibre 12', unitPriceCents: 1_740, costKnown: true },
    ],
    regularPriceCents: REGULAR_CENTS,
    costCents: known ? 36_000 : null,
    minMarginBp: 1_500,
    lowestPriceCents: known ? LOWEST_CENTS : null,
    suggestedPriceCents: known ? SUGGESTED_CENTS : null,
    status: known ? 'ok' : 'unknown_cost',
  };
}

/**
 * Serves `GET /promotions/combos/quote`, `GET /promotions/combos/decisions` and `POST` approvals and dismissals.
 *
 * @returns `true` if it handled the request.
 */
export async function handleComboDecisions(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  if (!url.pathname.startsWith('/promotions/combos/')) {
    return false;
  }
  if (context.role !== 'owner') {
    context.send(context.role === null ? 401 : 403);
    return true;
  }
  const route = `${request.method} ${url.pathname}`;
  if (route === 'GET /promotions/combos/quote') {
    context.send(200, quote(url));
  } else if (route === 'GET /promotions/combos/decisions') {
    context.send(200, [...decisions.values()].reverse());
  } else if (route === 'POST /promotions/combos/approvals' || route === 'POST /promotions/combos/dismissals') {
    const body = JSON.parse(await context.readBody()) as Record<string, unknown>;
    const approval = route.endsWith('approvals');
    const id = String(body.id);
    if (decisions.has(id)) {
      context.send(200, decisions.get(id));
      return true;
    }
    const price = Number(body.bundlePriceCents);
    if (approval && price < LOWEST_CENTS) {
      context.send(422, { code: 'below_minimum_margin', lowestPriceCents: LOWEST_CENTS, minMarginBp: 1_500 });
      return true;
    }
    const productIds = [...(body.productIds as string[])].sort();
    const decision = {
      id,
      productIds,
      decision: approval ? 'approved' : 'dismissed',
      ruleId: approval ? id : null,
      ruleRemoved: false,
      suggestion: body.suggestion,
      bundlePriceCents: approval ? price : null,
      marginBp: approval ? 2_000 : null,
      validFrom: approval ? body.validFrom : null,
      validUntil: approval ? body.validUntil : null,
      dismissedUntil: approval ? null : addDays(Number(body.days)),
      decidedAt: new Date().toISOString(),
    };
    decisions.set(id, decision);
    context.send(201, decision);
  } else {
    context.send(404);
  }
  return true;
}
