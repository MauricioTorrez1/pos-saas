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

/** A client of the promotion endpoints bound to one request's token. Server-side only. */
export interface PromotionsApi {
  list(): Promise<CoreResult<StoredRule[]>>;
  /** Creates a rule; its UUIDv7 works as the idempotency key. */
  create(id: string, definition: unknown): Promise<CoreResult<StoredRule>>;
  /** Replaces the definition made over the revision the owner saw. */
  update(id: string, revision: number, definition: unknown): Promise<CoreResult<StoredRule>>;
  /** Removes a rule logically; the registers stop applying it. */
  remove(id: string): Promise<CoreResult<null>>;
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
  };
}
