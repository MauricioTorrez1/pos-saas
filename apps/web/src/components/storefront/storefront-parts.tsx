import Link from 'next/link';
import type { ReactNode } from 'react';
import { CartLink } from './cart-parts';
import {
  availabilityLabel,
  formatStorefrontPrice,
  perUnitLabel,
  type Availability,
  type StorefrontProduct,
} from '@/lib/storefront/storefront';

/**
 * The stock state as a small label. The words carry the meaning; the color only helps.
 *
 * @param props.availability - The state the core decided.
 */
export function AvailabilityBadge({ availability }: { availability: Availability }) {
  return <span className={`store-badge store-badge--${availability}`}>{availabilityLabel(availability)}</span>;
}

/**
 * The price with VAT and what one unit is.
 *
 * @param props.product - The product.
 */
export function StorefrontPrice({ product }: { product: Pick<StorefrontProduct, 'unitPriceE4' | 'unit'> }) {
  return (
    <p className="store-price">
      <span className="store-price__amount">{formatStorefrontPrice(product.unitPriceE4)}</span>{' '}
      <span className="store-price__unit">{perUnitLabel(product.unit)}, IVA incluido</span>
    </p>
  );
}

/**
 * The photo of a product, or a quiet frame without one. The address is the owner's and the server never fetches it;
 * the browser loads it without sending which page asked.
 *
 * @param props.product - The product.
 * @param props.large - Whether it is the photo of the product page.
 */
export function StorefrontPhoto({ product, large = false }: { product: Pick<StorefrontProduct, 'imageUrl' | 'name'>; large?: boolean }) {
  const className = large ? 'store-photo store-photo--large' : 'store-photo';
  if (!product.imageUrl) {
    return <div className={`${className} store-photo--empty`} aria-hidden="true" />;
  }
  return (
    <img className={className} src={product.imageUrl} alt={product.name} loading="lazy" referrerPolicy="no-referrer" />
  );
}

/**
 * A product in the list of a storefront, with the id and the unit an order needs (F3-03).
 *
 * @param props.slug - The slug of the storefront.
 * @param props.product - The product.
 */
export function ProductCard({ slug, product }: { slug: string; product: StorefrontProduct }) {
  const href = `/tienda/${encodeURIComponent(slug)}/producto/${encodeURIComponent(product.id)}`;
  return (
    <li className="store-card" data-product-id={product.id} data-unit={product.unit}>
      <Link href={href} className="store-card__link">
        <StorefrontPhoto product={product} />
        <h2 className="store-card__name">{product.name}</h2>
      </Link>
      {product.category ? <p className="store-card__category">{product.category}</p> : null}
      <StorefrontPrice product={product} />
      <AvailabilityBadge availability={product.availability} />
    </li>
  );
}

/**
 * The frame of every storefront page: its name, the search and a short footer.
 *
 * @param props.slug - The slug of the storefront.
 * @param props.name - The name the owner shows.
 * @param props.query - The search typed, to keep it in the box.
 * @param props.children - The page.
 */
export function StorefrontShell({ slug, name, query, children }: { slug: string; name: string; query?: string | null; children: ReactNode }) {
  return (
    <div className="store">
      <header className="store__bar">
        <Link href={`/tienda/${encodeURIComponent(slug)}`} className="store__name">
          {name}
        </Link>
        <form method="get" action={`/tienda/${encodeURIComponent(slug)}`} className="store__search" role="search">
          <label htmlFor="store-search" className="visually-hidden">
            Buscar productos
          </label>
          <input id="store-search" name="q" type="search" defaultValue={query ?? ''} placeholder="Buscar productos" maxLength={80} />
          <button type="submit" className="button">
            Buscar
          </button>
        </form>
        <CartLink slug={slug} />
      </header>
      <main className="store__main">{children}</main>
      <footer className="store__footer">
        <p>Precios con IVA incluido. Al hacer un pedido apartamos tus productos mientras se paga.</p>
      </footer>
    </div>
  );
}

/**
 * The page shown when the storefront could not be read: too many visits or the system did not answer.
 *
 * @param props.reason - Why.
 */
export function StorefrontUnavailable({ reason }: { reason: 'busy' | 'unavailable' }) {
  return (
    <main className="home">
      <section className="home__card" aria-labelledby="store-unavailable">
        <h1 id="store-unavailable" className="home__title">
          {reason === 'busy' ? 'Demasiadas visitas' : 'La tienda no está disponible'}
        </h1>
        <p className="home__lead">
          {reason === 'busy'
            ? 'Recibimos muchas visitas en este momento. Intenta de nuevo en un minuto.'
            : 'No pudimos comunicarnos con el sistema. Intenta de nuevo en unos minutos.'}
        </p>
      </section>
    </main>
  );
}
