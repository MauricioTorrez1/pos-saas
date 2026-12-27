import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type {
  DirectoryEntry,
  ListQuery,
  SitemapEntry,
  Storefront,
  StorefrontProduct,
  StorefrontProductPage,
} from './storefront';

/** Outcome of a public call: the body, or why there is none. */
export type PublicResult<T> = { ok: true; data: T } | { ok: false; reason: 'not_found' | 'busy' | 'unavailable' };

const REQUEST_TIMEOUT_MS = 10_000;
/** How long the panel keeps a public answer of the core, the same minute the core announces (ADR 0155). */
export const REVALIDATE_SECONDS = 60;
/** The tag of every kept public answer, so a change of the owner forgets them at once (`updateTag`). */
export const STOREFRONT_CACHE_TAG = 'storefront';

type Fetcher = (input: string, init?: RequestInit & { next?: { revalidate?: number; tags?: string[] } }) => Promise<Response>;

/**
 * A client of the public storefront endpoints of the core. They need no token; the answers are kept for a minute
 * by Next's data cache, so a visited page costs the core one request a minute.
 */
export interface PublicStorefrontApi {
  directory(): Promise<PublicResult<DirectoryEntry[]>>;
  storefront(slug: string): Promise<PublicResult<Storefront>>;
  products(slug: string, query: ListQuery): Promise<PublicResult<StorefrontProductPage>>;
  product(slug: string, productId: string): Promise<PublicResult<StorefrontProduct>>;
  sitemap(slug: string): Promise<PublicResult<SitemapEntry[]>>;
}

/**
 * Creates the client.
 *
 * @param coreApiUrl - Address of the core.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createPublicStorefrontApi(coreApiUrl: URL, fetcher: Fetcher = fetch): PublicStorefrontApi {
  async function call<T>(path: string): Promise<PublicResult<T>> {
    try {
      const response = await fetcher(new URL(path, coreApiUrl).toString(), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        next: { revalidate: REVALIDATE_SECONDS, tags: [STOREFRONT_CACHE_TAG] },
      });
      if (response.ok) {
        return { ok: true, data: (await response.json()) as T };
      }
      if (response.status === 404) {
        return { ok: false, reason: 'not_found' };
      }
      return { ok: false, reason: response.status === 429 ? 'busy' : 'unavailable' };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }
  const base = (slug: string) => `/public/storefronts/${encodeURIComponent(slug)}`;
  return {
    directory() {
      return call<DirectoryEntry[]>('/public/storefronts');
    },
    storefront(slug) {
      return call<Storefront>(base(slug));
    },
    products(slug, query) {
      const params = new URLSearchParams({ page: String(query.page) });
      if (query.query) {
        params.set('query', query.query);
      }
      if (query.category) {
        params.set('category', query.category);
      }
      return call<StorefrontProductPage>(`${base(slug)}/products?${params}`);
    },
    product(slug, productId) {
      return call<StorefrontProduct>(`${base(slug)}/products/${encodeURIComponent(productId)}`);
    },
    sitemap(slug) {
      return call<SitemapEntry[]>(`${base(slug)}/sitemap`);
    },
  };
}

/** The settings of the storefront as the owner sees and sends them (`/storefront/settings`). */
export interface StorefrontSettings {
  slug: string | null;
  displayName: string | null;
  description: string | null;
  enabled: boolean;
  /** What the web keeps back of every product, in thousandths of its base unit. */
  safetyMarginMilli: number;
  /** At or below this much left after the margin, the web says «Pocas piezas». */
  lowStockMilli: number;
}

/** A product of the catalog in the owner's storefront list (`GET /storefront/products`). */
export interface ListedProduct {
  id: string;
  name: string;
  unit: string;
  unitPriceE4: number;
  active: boolean;
  published: boolean;
  category: string | null;
  description: string | null;
  imageUrl: string | null;
  safetyMarginMilli: number | null;
}

/** The storefront fields of a published product. */
export interface Publication {
  category: string | null;
  description: string | null;
  imageUrl: string | null;
  safetyMarginMilli: number | null;
}

/** A client of the owner's storefront endpoints bound to one request's token. Server-side only. */
export interface StorefrontApi {
  settings(): Promise<CoreResult<StorefrontSettings>>;
  saveSettings(settings: StorefrontSettings): Promise<CoreResult<StorefrontSettings>>;
  products(query: string | null, onlyPublished: boolean): Promise<CoreResult<ListedProduct[]>>;
  publish(productId: string, publication: Publication): Promise<CoreResult<Publication>>;
  unpublish(productId: string): Promise<CoreResult<null>>;
}

/**
 * Creates a client of `/storefront`. Only the owner holds `storefront.manage`; the core answers 403 to anyone else
 * whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createStorefrontApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): StorefrontApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    settings() {
      return call<StorefrontSettings>('/storefront/settings');
    },
    saveSettings(settings) {
      return call<StorefrontSettings>('/storefront/settings', { method: 'PUT', body: JSON.stringify(settings) });
    },
    products(query, onlyPublished) {
      const params = new URLSearchParams();
      if (query) {
        params.set('query', query);
      }
      if (onlyPublished) {
        params.set('published', 'true');
      }
      const search = params.toString();
      return call<ListedProduct[]>(search ? `/storefront/products?${search}` : '/storefront/products');
    },
    publish(productId, publication) {
      return call<Publication>(`/storefront/products/${encodeURIComponent(productId)}`, {
        method: 'PUT',
        body: JSON.stringify(publication),
      });
    },
    unpublish(productId) {
      return call<null>(`/storefront/products/${encodeURIComponent(productId)}`, { method: 'DELETE' });
    },
  };
}
