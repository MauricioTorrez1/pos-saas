/**
 * The promotion endpoints of the core (`/promotions/rules`, F3-10), in memory, for the Playwright tests of F3-16. It
 * keeps the contract the panel relies on: only the owner, the client's UUIDv7 as idempotency key, the revision for
 * changes (409 when it moved), a logical removal, and a 422 with the shared code. The full validation is the core's
 * own, tested by PromotionRuleParserTest and the shared cases.
 */
import type { IncomingMessage } from 'node:http';
import type { CoreContext } from './fake-core.ts';

/** A name the fake refuses with `invalid_name`, so a test sees a message mapped from the core. */
export const REFUSED_NAME = 'Rechazada por el núcleo';

interface StoredRule {
  id: string;
  revision: number;
  definition: Record<string, unknown>;
  updatedAt: string;
}

const rules = new Map<string, StoredRule>();

interface StoredCoupon {
  id: string;
  revision: number;
  definition: Record<string, unknown>;
  updatedAt: string;
  redeemed: number;
  held: number;
}

/** The coupons of the business (F3-15), with the uses the core would count. */
const coupons = new Map<string, StoredCoupon>();

const MOSTRADOR = '0193a000-0000-7000-8000-0000000000c1';
const BODEGA = '0193a000-0000-7000-8000-0000000000c2';
const BRUSH_DEAL = '0193a000-0000-7000-8000-0000000000a1';

interface FakeDiscrepancy {
  id: string;
  folio: number;
  registerId: string;
  registerName: string;
  completedAt: string;
  reason: 'discount_differs' | 'could_not_revalidate';
  appliedDiscountCents: number;
  expectedDiscountCents: number | null;
  error: string | null;
  lines: unknown[];
  review: { reviewedAt: string; reviewedBy: string; reviewerName: string; note: string | null } | null;
}

/** Two sales the core flagged (ADR 0144): one with a discount above the 3x2, one it could not check. */
function seededDiscrepancies(): FakeDiscrepancy[] {
  return [
    {
      id: '0193a000-0000-7000-8000-0000000000d1',
      folio: 120,
      registerId: MOSTRADOR,
      registerName: 'Mostrador',
      completedAt: '2026-12-20T18:00:00Z',
      reason: 'discount_differs',
      appliedDiscountCents: 6_000,
      expectedDiscountCents: 5_000,
      error: null,
      lines: [
        {
          lineId: '0193a000-0000-7000-8000-0000000000e1',
          lineNumber: 1,
          productName: 'Brocha de 4 pulgadas',
          appliedBaseCents: 15_000,
          expectedBaseCents: 15_000,
          appliedDiscountCents: 6_000,
          expectedDiscountCents: 5_000,
          appliedRules: [{ ruleId: BRUSH_DEAL, ruleRevision: 1, ruleName: '3x2 en brochas', discountCents: 6_000 }],
          expectedRules: [{ ruleId: BRUSH_DEAL, ruleRevision: 2, ruleName: '3x2 en brochas', discountCents: 5_000 }],
        },
      ],
      review: null,
    },
    {
      id: '0193a000-0000-7000-8000-0000000000d2',
      folio: 45,
      registerId: BODEGA,
      registerName: 'Bodega',
      completedAt: '2026-12-10T18:00:00Z',
      reason: 'could_not_revalidate',
      appliedDiscountCents: 1_000,
      expectedDiscountCents: null,
      error: 'quantity has more than 3 decimals',
      lines: [],
      review: null,
    },
  ];
}

let discrepancies = seededDiscrepancies();

/** Forgets every rule and brings back the flagged sales. */
export function resetPromotions(): void {
  rules.clear();
  coupons.clear();
  discrepancies = seededDiscrepancies();
}

/** Serves `GET /promotions/discrepancies` with its filters and `POST /promotions/discrepancies/{id}/review`. */
async function handleDiscrepancies(request: IncomingMessage, url: URL, context: CoreContext): Promise<void> {
  const review = /^\/promotions\/discrepancies\/([0-9a-f-]{36})\/review$/.exec(url.pathname);
  if (review && request.method === 'POST') {
    const found = discrepancies.find((item) => item.id === review[1]);
    if (!found) {
      context.send(404, { detail: 'No such flagged sale', code: 'discrepancy_not_found' });
      return;
    }
    const body = JSON.parse((await context.readBody()) || '{}') as { note?: string | null };
    found.review ??= { reviewedAt: new Date().toISOString(), reviewedBy: 'owner', reviewerName: 'Dueña', note: body.note ?? null };
    context.send(200, { ...found, saleId: `${found.id}-sale`, detectedAt: found.completedAt });
    return;
  }
  const state = url.searchParams.get('state') ?? 'pending';
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const register = url.searchParams.get('registerId');
  const day = (item: FakeDiscrepancy) => item.completedAt.slice(0, 10);
  context.send(
    200,
    discrepancies
      .filter((item) => state === 'all' || (state === 'reviewed') === (item.review !== null))
      .filter((item) => (!from || day(item) >= from) && (!to || day(item) <= to))
      .filter((item) => !register || item.registerId === register)
      .map((item) => ({ ...item, saleId: `${item.id}-sale`, detectedAt: item.completedAt })),
  );
}

function refusal(definition: Record<string, unknown>): string | null {
  // Version 3 is a rule marked «Solo con cupón» (F3-15).
  if (definition.schemaVersion !== 1 && definition.schemaVersion !== 3) {
    return 'unsupported_version';
  }
  return definition.name === REFUSED_NAME ? 'invalid_name' : null;
}

function save(id: string, revision: number, definition: Record<string, unknown>): StoredRule {
  const rule = { id, revision, definition, updatedAt: new Date().toISOString() };
  rules.set(id, rule);
  return rule;
}

/**
 * Serves `GET`/`POST /promotions/rules`, `PUT`/`DELETE /promotions/rules/{id}` and the flagged sales.
 *
 * @returns `true` if it handled the request.
 */
export async function handlePromotions(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const one = /^\/promotions\/rules\/([0-9a-f-]{36})$/.exec(url.pathname);
  const flagged = url.pathname.startsWith('/promotions/discrepancies');
  const coupon = url.pathname === '/coupons' || /^\/coupons\/[0-9a-f-]{36}$/.test(url.pathname);
  if (url.pathname !== '/promotions/rules' && !one && !flagged && !coupon) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner') {
    context.send(403, { detail: 'Forbidden' });
    return true;
  }
  if (flagged) {
    await handleDiscrepancies(request, url, context);
    return true;
  }
  if (coupon) {
    await handleCoupons(request, url, context);
    return true;
  }
  if (!one && request.method === 'GET') {
    context.send(200, [...rules.values()].sort((a, b) => a.id.localeCompare(b.id)));
    return true;
  }
  if (!one && request.method === 'POST') {
    const body = JSON.parse(await context.readBody()) as { id: string; definition: Record<string, unknown> };
    const code = refusal(body.definition);
    const earlier = rules.get(body.id);
    if (code) {
      context.send(422, { detail: 'Refused. Nothing changed.', code });
    } else if (earlier) {
      const same = JSON.stringify(earlier.definition) === JSON.stringify(body.definition);
      context.send(same ? 200 : 409, same ? earlier : { detail: 'Another rule has this id', code: 'rule_conflict' });
    } else {
      context.send(201, save(body.id, 1, body.definition));
    }
    return true;
  }
  const rule = one ? rules.get(one[1]!) : undefined;
  if (one && request.method === 'PUT') {
    const body = JSON.parse(await context.readBody()) as { revision: number; definition: Record<string, unknown> };
    const code = refusal(body.definition);
    if (!rule) {
      context.send(404, { detail: 'No such rule', code: 'rule_not_found' });
    } else if (code) {
      context.send(422, { detail: 'Refused. Nothing changed.', code });
    } else if (rule.revision !== body.revision) {
      context.send(409, { detail: 'The rule changed', code: 'rule_conflict' });
    } else {
      context.send(200, save(rule.id, rule.revision + 1, body.definition));
    }
    return true;
  }
  if (one && request.method === 'DELETE') {
    rules.delete(one[1]!);
    context.send(204);
    return true;
  }
  context.send(405);
  return true;
}

/**
 * Serves `GET`/`POST /coupons` and `PUT`/`DELETE /coupons/{id}` (F3-15, ADR 0153): a code is unique among the coupons
 * that were not archived, and it never changes.
 */
async function handleCoupons(request: IncomingMessage, url: URL, context: CoreContext): Promise<void> {
  const id = /^\/coupons\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  const codeTaken = (code: unknown, except: string | null) => [...coupons.values()].some((other) => other.id !== except && other.definition.code === code);
  if (id === undefined && request.method === 'GET') {
    context.send(200, [...coupons.values()].sort((a, b) => a.id.localeCompare(b.id)));
    return;
  }
  if (id === undefined && request.method === 'POST') {
    const body = JSON.parse(await context.readBody()) as { id: string; definition: Record<string, unknown> };
    const earlier = coupons.get(body.id);
    if (earlier) {
      context.send(200, earlier);
    } else if (codeTaken(body.definition.code, null)) {
      context.send(409, { detail: 'Another coupon has this code', code: 'coupon_code_taken' });
    } else {
      const created = { id: body.id, revision: 1, definition: body.definition, updatedAt: new Date().toISOString(), redeemed: 0, held: 0 };
      coupons.set(body.id, created);
      context.send(201, created);
    }
    return;
  }
  const stored = id === undefined ? undefined : coupons.get(id);
  if (!stored) {
    context.send(404, { detail: 'No such coupon', code: 'coupon_not_found' });
    return;
  }
  if (request.method === 'PUT') {
    const body = JSON.parse(await context.readBody()) as { revision: number; definition: Record<string, unknown> };
    if (body.definition.code !== stored.definition.code) {
      context.send(409, { detail: 'The code never changes', code: 'coupon_code_immutable' });
    } else if (body.revision !== stored.revision) {
      context.send(409, { detail: 'The coupon changed', code: 'coupon_conflict' });
    } else {
      const updated = { ...stored, revision: stored.revision + 1, definition: body.definition, updatedAt: new Date().toISOString() };
      coupons.set(stored.id, updated);
      context.send(200, updated);
    }
    return;
  }
  if (request.method === 'DELETE') {
    coupons.delete(stored.id);
    context.send(204);
    return;
  }
  context.send(405);
}
