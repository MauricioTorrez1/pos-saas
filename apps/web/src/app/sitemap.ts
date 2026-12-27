import type { MetadataRoute } from 'next';
import { loadConfig } from '@/lib/config';
import { sitemapUrls, type DirectoryEntry, type SitemapEntry } from '@/lib/storefront/storefront';
import { createPublicStorefrontApi } from '@/lib/storefront/storefront-api';

// Read from the environment of the running server, never at build time (ADR 0130).
export const dynamic = 'force-dynamic';

/**
 * `sitemap.xml` (ADR 0155): the front page of every storefront that is turned on and the page of each product it
 * shows. A storefront the core cannot list right now is left out until the next visit of the search engine.
 *
 * @returns The addresses with when each last changed.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const config = loadConfig();
  const api = createPublicStorefrontApi(config.coreApiUrl);
  const directory = await api.directory();
  if (!directory.ok) {
    return [];
  }
  const storefronts: { entry: DirectoryEntry; products: SitemapEntry[] }[] = [];
  for (const entry of directory.data) {
    const products = await api.sitemap(entry.slug);
    storefronts.push({ entry, products: products.ok ? products.data : [] });
  }
  return sitemapUrls(config.baseUrl, storefronts).map(({ url, lastModified }) => ({ url, lastModified }));
}
