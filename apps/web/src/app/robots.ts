import type { MetadataRoute } from 'next';
import { loadConfig } from '@/lib/config';

// Read from the environment of the running server, never at build time (ADR 0130).
export const dynamic = 'force-dynamic';

/**
 * `robots.txt` (ADR 0155): search engines may read the public storefronts and nothing else. The panel, the
 * self-invoicing portal, the repair page and the sign-in are not for a search engine.
 *
 * @returns The rules and the address of the sitemap.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/tienda/', disallow: '/' }],
    sitemap: new URL('/sitemap.xml', loadConfig().baseUrl).toString(),
  };
}
