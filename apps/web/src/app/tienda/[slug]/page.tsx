import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ProductCard, StorefrontShell, StorefrontUnavailable } from '@/components/storefront/storefront-parts';
import { loadConfig } from '@/lib/config';
import { visitorAddress } from '@/lib/self-invoice/rate-limit';
import {
  isStorefrontSlug,
  jsonLdText,
  listPath,
  readListQuery,
  storefrontUrl,
  storeJsonLd,
} from '@/lib/storefront/storefront';
import { createPublicStorefrontApi } from '@/lib/storefront/storefront-api';
import { storefrontVisits } from '@/lib/storefront/storefront-form';

interface StorefrontPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function publicApi() {
  return createPublicStorefrontApi(loadConfig().coreApiUrl);
}

/**
 * The title, description, canonical address and Open Graph of the front page. A search, a category or a later page
 * points its canonical address to the plain list and asks not to be indexed, so Google keeps one page per storefront.
 */
export async function generateMetadata({ params, searchParams }: StorefrontPageProps): Promise<Metadata> {
  const { slug } = await params;
  const result = isStorefrontSlug(slug) ? await publicApi().storefront(slug) : null;
  if (!result?.ok) {
    return { title: { absolute: 'Tienda no encontrada' }, robots: { index: false, follow: false } };
  }
  const storefront = result.data;
  const query = readListQuery(await searchParams);
  const filtered = query.query !== null || query.category !== null || query.page > 1;
  const canonical = storefrontUrl(loadConfig().baseUrl, storefront.slug);
  const description = storefront.description ?? `Productos de ${storefront.name} con precio e IVA incluido.`;
  return {
    title: { absolute: storefront.name },
    description,
    alternates: { canonical },
    openGraph: { type: 'website', title: storefront.name, description, url: canonical, siteName: storefront.name, locale: 'es_MX' },
    robots: filtered ? { index: false, follow: true } : { index: true, follow: true },
  };
}

/**
 * The public front page of a storefront (F3-01, ADR 0155): its products with price with VAT and stock state, a search
 * and the categories. It needs no session: the proxy lets `/tienda` through. Rendered on the server, so the products
 * are already in the HTML a search engine reads.
 */
export default async function StorefrontPage({ params, searchParams }: StorefrontPageProps) {
  const { slug } = await params;
  if (!isStorefrontSlug(slug)) {
    notFound();
  }
  if (!storefrontVisits.tryAcquire(visitorAddress(await headers()))) {
    return <StorefrontUnavailable reason="busy" />;
  }
  const api = publicApi();
  const query = readListQuery(await searchParams);
  const [front, page] = await Promise.all([api.storefront(slug), api.products(slug, query)]);
  if (!front.ok || !page.ok) {
    const reason = !front.ok ? front.reason : page.ok ? 'unavailable' : page.reason;
    if (reason === 'not_found') {
      notFound();
    }
    return <StorefrontUnavailable reason={reason} />;
  }
  const storefront = front.data;
  const { items, totalItems, pageSize } = page.data;
  const pages = Math.max(1, Math.ceil(totalItems / pageSize));
  const filtered = query.query !== null || query.category !== null;
  return (
    <StorefrontShell slug={storefront.slug} name={storefront.name} query={query.query}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(storeJsonLd(loadConfig().baseUrl, storefront)) }} />
      <section className="store__intro" aria-labelledby="store-title">
        <h1 id="store-title">{query.category ?? (query.query ? `Resultados de «${query.query}»` : storefront.name)}</h1>
        {!filtered && storefront.description ? <p className="store__lead">{storefront.description}</p> : null}
      </section>
      {storefront.categories.length > 0 ? (
        <nav className="store__categories" aria-label="Categorías">
          <Link href={listPath(slug, { query: null, category: null, page: 1 })} aria-current={query.category === null ? 'page' : undefined}>
            Todo
          </Link>
          {storefront.categories.map((category) => (
            <Link
              key={category.name}
              href={listPath(slug, { query: null, category: category.name, page: 1 })}
              aria-current={query.category === category.name ? 'page' : undefined}
            >
              {category.name} <span className="store__count">({category.productCount})</span>
            </Link>
          ))}
        </nav>
      ) : null}
      {items.length === 0 ? (
        <p className="store__empty">
          {filtered ? 'No encontramos productos con esa búsqueda.' : 'Esta tienda todavía no tiene productos en línea.'}
        </p>
      ) : (
        <ul className="store-grid" aria-label="Productos">
          {items.map((product) => (
            <ProductCard key={product.id} slug={slug} product={product} />
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav className="store__pages" aria-label="Páginas">
          {query.page > 1 ? <Link href={listPath(slug, { ...query, page: query.page - 1 })}>Anterior</Link> : null}
          <span>
            Página {query.page} de {pages}
          </span>
          {query.page < pages ? <Link href={listPath(slug, { ...query, page: query.page + 1 })}>Siguiente</Link> : null}
        </nav>
      ) : null}
    </StorefrontShell>
  );
}
