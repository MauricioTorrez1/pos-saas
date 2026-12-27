import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/storefront/cart-parts';
import {
  AvailabilityBadge,
  StorefrontPhoto,
  StorefrontPrice,
  StorefrontShell,
  StorefrontUnavailable,
} from '@/components/storefront/storefront-parts';
import { loadConfig } from '@/lib/config';
import { visitorAddress } from '@/lib/self-invoice/rate-limit';
import {
  formatStorefrontPrice,
  isProductId,
  isStorefrontSlug,
  jsonLdText,
  listPath,
  perUnitLabel,
  productJsonLd,
  productUrl,
} from '@/lib/storefront/storefront';
import { createPublicStorefrontApi } from '@/lib/storefront/storefront-api';
import { storefrontVisits } from '@/lib/storefront/storefront-form';

interface ProductPageProps {
  params: Promise<{ slug: string; id: string }>;
}

async function load(slug: string, id: string) {
  if (!isStorefrontSlug(slug) || !isProductId(id)) {
    return null;
  }
  const api = createPublicStorefrontApi(loadConfig().coreApiUrl);
  const [front, product] = await Promise.all([api.storefront(slug), api.product(slug, id)]);
  return { front, product };
}

/** The title, description, canonical address and Open Graph of a product page. */
export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { slug, id } = await params;
  const loaded = await load(slug, id);
  if (!loaded?.front.ok || !loaded.product.ok) {
    return { title: { absolute: 'Producto no encontrado' }, robots: { index: false, follow: false } };
  }
  const storefront = loaded.front.data;
  const product = loaded.product.data;
  const canonical = productUrl(loadConfig().baseUrl, storefront.slug, product.id);
  const description =
    product.description?.slice(0, 160) ??
    `${product.name} a ${formatStorefrontPrice(product.unitPriceE4)} ${perUnitLabel(product.unit)}, IVA incluido, en ${storefront.name}.`;
  return {
    title: { absolute: `${product.name} · ${storefront.name}` },
    description,
    alternates: { canonical },
    openGraph: {
      type: 'website',
      title: product.name,
      description,
      url: canonical,
      siteName: storefront.name,
      locale: 'es_MX',
      ...(product.imageUrl ? { images: [{ url: product.imageUrl, alt: product.name }] } : {}),
    },
    robots: { index: true, follow: true },
  };
}

/**
 * The public page of one product of a storefront (F3-01, F3-02, ADR 0155), with its structured data (`Product` with an
 * `Offer`) so a search engine can show its price and whether there is stock.
 */
export default async function StorefrontProductPage({ params }: ProductPageProps) {
  const { slug, id } = await params;
  if (!isStorefrontSlug(slug) || !isProductId(id)) {
    notFound();
  }
  if (!storefrontVisits.tryAcquire(visitorAddress(await headers()))) {
    return <StorefrontUnavailable reason="busy" />;
  }
  const loaded = await load(slug, id);
  if (!loaded) {
    notFound();
  }
  const { front, product } = loaded;
  if (!front.ok || !product.ok) {
    const reason = !front.ok ? front.reason : product.ok ? 'unavailable' : product.reason;
    if (reason === 'not_found') {
      notFound();
    }
    return <StorefrontUnavailable reason={reason} />;
  }
  const storefront = front.data;
  const item = product.data;
  return (
    <StorefrontShell slug={storefront.slug} name={storefront.name}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdText(productJsonLd(loadConfig().baseUrl, storefront, item)) }}
      />
      <nav className="store__crumbs" aria-label="Ruta">
        <Link href={listPath(slug, { query: null, category: null, page: 1 })}>{storefront.name}</Link>
        {item.category ? (
          <>
            {' / '}
            <Link href={listPath(slug, { query: null, category: item.category, page: 1 })}>{item.category}</Link>
          </>
        ) : null}
      </nav>
      <article className="store-product" data-product-id={item.id} data-unit={item.unit}>
        <StorefrontPhoto product={item} large />
        <div className="store-product__body">
          <h1>{item.name}</h1>
          <StorefrontPrice product={item} />
          <AvailabilityBadge availability={item.availability} />
          {item.description ? <p className="store-product__description">{item.description}</p> : null}
          <AddToCart slug={storefront.slug} product={item} />
        </div>
      </article>
    </StorefrontShell>
  );
}
