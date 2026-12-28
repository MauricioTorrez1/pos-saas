import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type { RepairOrderDetail, RepairOrderPage, RepairPhotoListing } from './types';

/** Orders per page of the list. The core accepts up to 100. */
export const REPAIR_PAGE_SIZE = 50;

/** A client of the repair endpoints bound to one request's token. Server-side only. */
export interface RepairsApi {
  search(query: string, page: number): Promise<CoreResult<RepairOrderPage>>;
  get(id: string): Promise<CoreResult<RepairOrderDetail>>;
  /** The intake photos with addresses signed for five minutes; 403 without `repair.photo.view`. */
  photos(id: string): Promise<CoreResult<RepairPhotoListing>>;
}

/**
 * Creates a client of the repair endpoints (ADR 0164, ADR 0167).
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 * @returns The client.
 */
export function createRepairsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): RepairsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const path = (id: string) => `/repairs/${encodeURIComponent(id)}`;
  return {
    search(query, page) {
      const params = new URLSearchParams({ page: String(page), size: String(REPAIR_PAGE_SIZE) });
      if (query.trim() !== '') {
        params.set('q', query.trim());
      }
      return call<RepairOrderPage>(`/repairs?${params.toString()}`);
    },
    get(id) {
      return call<RepairOrderDetail>(path(id));
    },
    photos(id) {
      return call<RepairPhotoListing>(`${path(id)}/photos`);
    },
  };
}
