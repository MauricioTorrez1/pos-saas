import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/**
 * A coupon as `GET /coupons` returns it (F3-15, ADR 0153). The definition stays `unknown` until `parseCoupon` reads it,
 * so a coupon of a later schema still shows up in the list.
 */
export interface StoredCoupon {
  id: string;
  /** The revision to send back when changing it. */
  revision: number;
  definition: unknown;
  /** When it last changed, ISO 8601. */
  updatedAt: string;
  /** How many sales used it. */
  redeemed: number;
  /** How many registers hold a use of it right now, for a sale being charged. */
  held: number;
}

/** A client of the coupon endpoints bound to one request's token. Server-side only. */
export interface CouponsApi {
  list(): Promise<CoreResult<StoredCoupon[]>>;
  /** Creates a coupon; its UUIDv7 works as the idempotency key. */
  create(id: string, definition: unknown): Promise<CoreResult<StoredCoupon>>;
  /** Replaces the definition made over the revision the owner saw; the code never changes. */
  update(id: string, revision: number, definition: unknown): Promise<CoreResult<StoredCoupon>>;
  /** Archives a coupon: no register can use it again, and past sales keep it. */
  remove(id: string): Promise<CoreResult<null>>;
}

/**
 * Creates a client of `/coupons`. Only the owner holds `promotion.manage`, so the core answers 403 to anyone else.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createCouponsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): CouponsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const couponPath = (id: string) => `/coupons/${encodeURIComponent(id)}`;
  return {
    list() {
      return call<StoredCoupon[]>('/coupons');
    },
    create(id, definition) {
      return call<StoredCoupon>('/coupons', { method: 'POST', body: JSON.stringify({ id, definition }) });
    },
    update(id, revision, definition) {
      return call<StoredCoupon>(couponPath(id), { method: 'PUT', body: JSON.stringify({ revision, definition }) });
    },
    remove(id) {
      return call<null>(couponPath(id), { method: 'DELETE' });
    },
  };
}
