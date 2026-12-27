import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { CheckoutForm } from '@/components/storefront/checkout-form';
import { StorefrontShell, StorefrontUnavailable } from '@/components/storefront/storefront-parts';
import { loadConfig } from '@/lib/config';
import { visitorAddress } from '@/lib/self-invoice/rate-limit';
import { fetchCheckoutOptions } from '@/lib/storefront/orders';
import { isStorefrontSlug } from '@/lib/storefront/storefront';
import { createPublicStorefrontApi } from '@/lib/storefront/storefront-api';
import { storefrontVisits } from '@/lib/storefront/storefront-form';
import { placeStorefrontOrder, requestOrderChallenge } from './actions';

interface CartPageProps {
  params: Promise<{ slug: string }>;
}

export const metadata: Metadata = { title: { absolute: 'Carrito' }, robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * The cart and checkout of a storefront (F3-03, ADR 0162). The cart lives in the buyer's browser; this page only
 * brings how the storefront takes orders. It is never indexed.
 */
export default async function StorefrontCartPage({ params }: CartPageProps) {
  const { slug } = await params;
  if (!isStorefrontSlug(slug)) {
    notFound();
  }
  if (!storefrontVisits.tryAcquire(visitorAddress(await headers()))) {
    return <StorefrontUnavailable reason="busy" />;
  }
  const coreApiUrl = loadConfig().coreApiUrl;
  const [front, options] = await Promise.all([createPublicStorefrontApi(coreApiUrl).storefront(slug), fetchCheckoutOptions(coreApiUrl, slug)]);
  if (!front.ok) {
    if (front.reason === 'not_found') {
      notFound();
    }
    return <StorefrontUnavailable reason={front.reason} />;
  }
  if (!options.ok) {
    return <StorefrontUnavailable reason={options.problem.code === 'too_many_requests' ? 'busy' : 'unavailable'} />;
  }
  return (
    <StorefrontShell slug={front.data.slug} name={front.data.name}>
      <h1>Carrito</h1>
      <CheckoutForm
        slug={front.data.slug}
        options={options.value}
        actions={{ requestChallenge: requestOrderChallenge, placeOrder: placeStorefrontOrder }}
      />
    </StorefrontShell>
  );
}
