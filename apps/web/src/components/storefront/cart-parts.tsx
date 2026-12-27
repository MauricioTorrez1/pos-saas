'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { isUnit } from '@pos-saas/money';
import { addToCart, readQuantity } from '@/lib/storefront/cart';
import { perUnitLabel } from '@/lib/storefront/storefront';
import { useCart } from './cart-store';

const UNIT_WORDS: Record<string, string> = { piece: 'piezas', meter: 'metros', kilogram: 'kilos', liter: 'litros' };

/**
 * The link to the cart in the bar of the storefront, with how many products it holds.
 *
 * @param props.slug - The storefront.
 */
export function CartLink({ slug }: { slug: string }) {
  const [lines] = useCart(slug);
  return (
    <Link href={`/tienda/${encodeURIComponent(slug)}/carrito`} className="button button--quiet store__cart">
      Carrito{lines.length > 0 ? ` (${lines.length})` : ''}
    </Link>
  );
}

interface AddToCartProps {
  slug: string;
  product: { id: string; name: string; unit: string; unitPriceE4: number; availability: string };
}

/**
 * Adds a product to the cart of the storefront with a quantity in its own unit: whole pieces, or meters and kilos
 * with up to three decimals. A product sold out on the web cannot be added.
 *
 * @param props.slug - The storefront.
 * @param props.product - The product as the storefront shows it.
 */
export function AddToCart({ slug, product }: AddToCartProps) {
  const [lines, save] = useCart(slug);
  const [quantity, setQuantity] = useState('1');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!isUnit(product.unit)) {
    return null;
  }
  const unit = product.unit;
  if (product.availability === 'out_of_stock') {
    return <p className="field__hint">Agotado en línea por ahora.</p>;
  }

  function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const milli = readQuantity(quantity, unit);
    if (milli === null) {
      setMessage({ ok: false, text: unit === 'piece' ? 'Escribe un número entero de piezas.' : 'Escribe una cantidad con hasta 3 decimales.' });
      return;
    }
    const next = addToCart(lines, { productId: product.id, name: product.name, unit, unitPriceE4: product.unitPriceE4, quantityMilli: milli });
    if (next.length === lines.length && !lines.some((line) => line.productId === product.id)) {
      setMessage({ ok: false, text: 'Tu carrito ya está lleno.' });
      return;
    }
    save(next);
    setMessage({ ok: true, text: 'Agregado al carrito.' });
  }

  const id = `add-${product.id}`;
  return (
    <form className="store-add" onSubmit={onAdd} aria-label={`Agregar ${product.name}`}>
      <label htmlFor={id} className="field__hint">
        Cantidad ({UNIT_WORDS[unit]}, {perUnitLabel(unit)})
      </label>
      <div className="store-add__row">
        <input
          id={id}
          name="quantity"
          inputMode={unit === 'piece' ? 'numeric' : 'decimal'}
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          maxLength={9}
        />
        <button type="submit" className="button">
          Agregar al carrito
        </button>
      </div>
      {message && (
        <p className={message.ok ? 'notice notice--ok' : 'notice notice--danger'} role="status">
          {message.text}{' '}
          {message.ok && <Link href={`/tienda/${encodeURIComponent(slug)}/carrito`}>Ver carrito</Link>}
        </p>
      )}
    </form>
  );
}
