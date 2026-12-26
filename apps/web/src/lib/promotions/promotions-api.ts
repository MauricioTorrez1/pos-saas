import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/**
 * A promotion rule as `GET /promotions/rules` returns it (F3-10, ADR 0141). The definition stays `unknown` until
 * `parsePromotionRule` reads it: a rule of a later schema version must still show up in the list.
 */
export interface StoredRule {
  id: string;
  /** The revision to send back when changing it. */
  revision: number;
  definition: unknown;
  /** When it last changed, ISO 8601. */
  updatedAt: string;
}

/** A rule behind an amount of a flagged line, with the revision that gave it. */
export interface RuleAmount {
  ruleId: string;
  /** `null` when the core no longer knows which revision was in force. */
  ruleRevision: number | null;
  ruleName: string | null;
  discountCents: number;
}

/** A line whose discount the core found different (ADR 0144). Money in whole cents. */
export interface DiscrepancyLine {
  lineId: string;
  lineNumber: number | null;
  productName: string | null;
  appliedBaseCents: number;
  expectedBaseCents: number;
  appliedDiscountCents: number;
  expectedDiscountCents: number;
  appliedRules: RuleAmount[];
  expectedRules: RuleAmount[];
}

/** A sale the core flagged, as `GET /promotions/discrepancies` returns it (ADR 0147). */
export interface Discrepancy {
  id: string;
  saleId: string;
  folio: number;
  registerId: string;
  registerName: string | null;
  completedAt: string;
  detectedAt: string;
  reason: 'discount_differs' | 'could_not_revalidate';
  appliedDiscountCents: number;
  /** `null` when the core could not evaluate the sale. */
  expectedDiscountCents: number | null;
  error: string | null;
  lines: DiscrepancyLine[];
  review: { reviewedAt: string; reviewedBy: string; reviewerName: string | null; note: string | null } | null;
}

/** Filters of the flagged sales; empty fields are left out. */
export interface DiscrepancyFilter {
  from?: string;
  to?: string;
  registerId?: string;
  state?: 'pending' | 'reviewed' | 'all';
}

/** A client of the promotion endpoints bound to one request's token. Server-side only. */
export interface PromotionsApi {
  list(): Promise<CoreResult<StoredRule[]>>;
  /** Creates a rule; its UUIDv7 works as the idempotency key. */
  create(id: string, definition: unknown): Promise<CoreResult<StoredRule>>;
  /** Replaces the definition made over the revision the owner saw. */
  update(id: string, revision: number, definition: unknown): Promise<CoreResult<StoredRule>>;
  /** Removes a rule logically; the registers stop applying it. */
  remove(id: string): Promise<CoreResult<null>>;
  /** The sales whose promotion discount the core could not confirm, newest first. */
  listDiscrepancies(filter: DiscrepancyFilter): Promise<CoreResult<Discrepancy[]>>;
  /** Marks a flagged sale as reviewed; the core audits it and answers the first review if it was already done. */
  reviewDiscrepancy(id: string, note: string | null): Promise<CoreResult<Discrepancy>>;
}

/**
 * Creates a client of `/promotions/rules`. Only the owner holds `promotion.manage`, so the core answers 403 to anyone
 * else, whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createPromotionsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): PromotionsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const rulePath = (id: string) => `/promotions/rules/${encodeURIComponent(id)}`;
  return {
    list() {
      return call<StoredRule[]>('/promotions/rules');
    },
    create(id, definition) {
      return call<StoredRule>('/promotions/rules', { method: 'POST', body: JSON.stringify({ id, definition }) });
    },
    update(id, revision, definition) {
      return call<StoredRule>(rulePath(id), { method: 'PUT', body: JSON.stringify({ revision, definition }) });
    },
    remove(id) {
      return call<null>(rulePath(id), { method: 'DELETE' });
    },
    listDiscrepancies(filter) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filter)) {
        if (value) {
          query.set(key, value);
        }
      }
      const suffix = query.size > 0 ? `?${query.toString()}` : '';
      return call<Discrepancy[]>(`/promotions/discrepancies${suffix}`);
    },
    reviewDiscrepancy(id, note) {
      return call<Discrepancy>(`/promotions/discrepancies/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
    },
  };
}
