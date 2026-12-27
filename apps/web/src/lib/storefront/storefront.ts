import { formatUnitPriceE4 } from '@pos-saas/money';

/** The stock state the core decides after the safety margin (F3-02, ADR 0155). The web never sees a number. */
export type Availability = 'in_stock' | 'low_stock' | 'out_of_stock';

/** A product as the public storefront shows it (`GET /public/storefronts/{slug}/products`). */
export interface StorefrontProduct {
  id: string;
  name: string;
  unit: string;
  /** Price with VAT per base unit, in ten-thousandths of a peso (ADR 0011). */
  unitPriceE4: number;
  category: string | null;
  imageUrl: string | null;
  /** Only on the product page. */
  description: string | null;
  availability: Availability;
  updatedAt: string;
}

/** A category of a storefront with how many products it has. */
export interface StorefrontCategory {
  name: string;
  productCount: number;
}

/** The front page of a storefront (`GET /public/storefronts/{slug}`). */
export interface Storefront {
  slug: string;
  name: string;
  description: string | null;
  categories: StorefrontCategory[];
  productCount: number;
  updatedAt: string;
}

/** A page of products. */
export interface StorefrontProductPage {
  items: StorefrontProduct[];
  page: number;
  pageSize: number;
  totalItems: number;
}

/** A product in the sitemap of a storefront. */
export interface SitemapEntry {
  id: string;
  updatedAt: string;
}

/** A storefront that is turned on (`GET /public/storefronts`). */
export interface DirectoryEntry {
  slug: string;
  updatedAt: string;
}

/** The shape of a slug, the same rule as the core: 3 to 40 lower-case letters, digits and single dashes. */
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Tells whether a text can be the slug of a storefront, so a page never asks the core for one that cannot exist.
 *
 * @param slug - The text from the address.
 * @returns Whether it has the shape of a slug.
 */
export function isStorefrontSlug(slug: string): boolean {
  return SLUG.test(slug) && !slug.includes('--');
}

/**
 * Tells whether a text is a product id.
 *
 * @param id - The text from the address.
 * @returns Whether it is a lower-case UUID.
 */
export function isProductId(id: string): boolean {
  return UUID.test(id);
}

const PER_PIECE = 'por pieza';
const PER_UNIT: Record<string, string> = {
  piece: PER_PIECE,
  meter: 'por metro',
  kilogram: 'por kilo',
  liter: 'por litro',
};

/**
 * Says what one unit of the price is, for the line under it.
 *
 * @param unit - The base unit of the product.
 * @returns For example «por metro»; «por pieza» for an unknown unit.
 */
export function perUnitLabel(unit: string): string {
  return PER_UNIT[unit] ?? PER_PIECE;
}

/**
 * Shows a price with VAT as people read it.
 *
 * @param unitPriceE4 - The price in ten-thousandths of a peso.
 * @returns For example «$189.00», or «$0.153» for a screw sold by the thousand.
 */
export function formatStorefrontPrice(unitPriceE4: number): string {
  return formatUnitPriceE4(unitPriceE4);
}

/**
 * The price as structured data wants it: a dot and at least two decimals, no sign and no commas.
 *
 * @param unitPriceE4 - The price in ten-thousandths of a peso.
 * @returns For example «189.00» or «0.153».
 */
export function schemaPrice(unitPriceE4: number): string {
  return formatUnitPriceE4(unitPriceE4).replace(/[$,]/g, '');
}

const AVAILABILITY_LABELS: Record<Availability, string> = {
  in_stock: 'Disponible',
  low_stock: 'Pocas piezas',
  out_of_stock: 'Agotado',
};

/**
 * The stock state in words, as the buyer reads it.
 *
 * @param availability - The state the core decided.
 * @returns «Disponible», «Pocas piezas» or «Agotado».
 */
export function availabilityLabel(availability: Availability): string {
  return AVAILABILITY_LABELS[availability] ?? AVAILABILITY_LABELS.out_of_stock;
}

const SCHEMA_AVAILABILITY: Record<Availability, string> = {
  in_stock: 'https://schema.org/InStock',
  low_stock: 'https://schema.org/LimitedAvailability',
  out_of_stock: 'https://schema.org/OutOfStock',
};

/**
 * The address of the front page of a storefront.
 *
 * @param baseUrl - The public address of the panel.
 * @param slug - The slug of the storefront.
 * @returns An absolute URL.
 */
export function storefrontUrl(baseUrl: URL, slug: string): string {
  return new URL(`/tienda/${encodeURIComponent(slug)}`, baseUrl).toString();
}

/**
 * The address of the page of a product.
 *
 * @param baseUrl - The public address of the panel.
 * @param slug - The slug of the storefront.
 * @param productId - The product.
 * @returns An absolute URL.
 */
export function productUrl(baseUrl: URL, slug: string, productId: string): string {
  return new URL(`/tienda/${encodeURIComponent(slug)}/producto/${encodeURIComponent(productId)}`, baseUrl).toString();
}

/**
 * The structured data (JSON-LD) of a product page: a `Product` with one `Offer` in Mexican pesos.
 *
 * @param baseUrl - The public address of the panel.
 * @param storefront - The storefront that sells it.
 * @param product - The product.
 * @returns The object to serialize in a `application/ld+json` script.
 */
export function productJsonLd(baseUrl: URL, storefront: Pick<Storefront, 'slug' | 'name'>, product: StorefrontProduct): object {
  const url = productUrl(baseUrl, storefront.slug, product.id);
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    ...(product.description ? { description: product.description } : {}),
    ...(product.imageUrl ? { image: product.imageUrl } : {}),
    ...(product.category ? { category: product.category } : {}),
    sku: product.id,
    url,
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'MXN',
      price: schemaPrice(product.unitPriceE4),
      availability: SCHEMA_AVAILABILITY[product.availability] ?? SCHEMA_AVAILABILITY.out_of_stock,
      seller: { '@type': 'Organization', name: storefront.name },
    },
  };
}

/**
 * The structured data (JSON-LD) of the front page of a storefront: a `Store`.
 *
 * @param baseUrl - The public address of the panel.
 * @param storefront - The storefront.
 * @returns The object to serialize in a `application/ld+json` script.
 */
export function storeJsonLd(baseUrl: URL, storefront: Storefront): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: storefront.name,
    ...(storefront.description ? { description: storefront.description } : {}),
    url: storefrontUrl(baseUrl, storefront.slug),
    currenciesAccepted: 'MXN',
  };
}

/**
 * Serializes structured data for a `<script type="application/ld+json">`, escaping `<` so a product name such as
 * `</script>` cannot close the script and run as HTML.
 *
 * @param data - The JSON-LD object.
 * @returns Safe text for the script.
 */
export function jsonLdText(data: object): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

/** What a list page asks for: the search, the category and the page. */
export interface ListQuery {
  query: string | null;
  category: string | null;
  page: number;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Reads the search, category and page from the address of a list page, with the same limits as the core.
 *
 * @param params - `q`, `categoria` and `pagina` of the address.
 * @returns What to ask the core for.
 */
export function readListQuery(params: Record<string, string | string[] | undefined>): ListQuery {
  const query = first(params.q)?.trim().slice(0, 80) || null;
  const category = first(params.categoria)?.trim().slice(0, 60) || null;
  const page = Number.parseInt(first(params.pagina) ?? '1', 10);
  return { query, category, page: Number.isFinite(page) ? Math.min(Math.max(page, 1), 100) : 1 };
}

/**
 * The address of a list page with a search, a category or a page; the canonical list has none of them.
 *
 * @param slug - The slug of the storefront.
 * @param query - What the list shows.
 * @returns A path such as `/tienda/tlapaleria?categoria=Herramienta&pagina=2`.
 */
export function listPath(slug: string, query: ListQuery): string {
  const params = new URLSearchParams();
  if (query.query) {
    params.set('q', query.query);
  }
  if (query.category) {
    params.set('categoria', query.category);
  }
  if (query.page > 1) {
    params.set('pagina', String(query.page));
  }
  const search = params.toString();
  return `/tienda/${encodeURIComponent(slug)}${search ? `?${search}` : ''}`;
}

/** One address of a sitemap. */
export interface SitemapUrl {
  url: string;
  lastModified: string;
}

/**
 * The addresses of the sitemap of the site: the front page of every storefront that is on and the page of each of
 * its products, at most 50,000 as the sitemap protocol allows.
 *
 * @param baseUrl - The public address of the panel.
 * @param storefronts - Each storefront with its products.
 * @returns The addresses with when each last changed.
 */
export function sitemapUrls(
  baseUrl: URL,
  storefronts: readonly { entry: DirectoryEntry; products: readonly SitemapEntry[] }[],
): SitemapUrl[] {
  const urls: SitemapUrl[] = [];
  for (const { entry, products } of storefronts) {
    urls.push({ url: storefrontUrl(baseUrl, entry.slug), lastModified: entry.updatedAt });
    for (const product of products) {
      urls.push({ url: productUrl(baseUrl, entry.slug, product.id), lastModified: product.updatedAt });
    }
  }
  return urls.slice(0, 50_000);
}
