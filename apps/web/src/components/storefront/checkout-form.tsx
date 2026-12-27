'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { cartLineCents, cartSubtotalCents, quantityText, readQuantity, setQuantity, type CartLine } from '@/lib/storefront/cart';
import {
  formatOrderCents,
  orderFieldMessage,
  orderProblemMessage,
  type CheckoutOptions,
  type Fulfilment,
  type PlaceOrderBody,
  type PublicOrder,
} from '@/lib/storefront/orders';
import { formatStorefrontPrice, perUnitLabel } from '@/lib/storefront/storefront';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import { solveChallenge, type Challenge } from '@/lib/self-invoice/proof-of-work';
import { uuidv7 } from '@/lib/uuid7';
import { useCart } from './cart-store';

/** The server actions the page calls; the page passes the real ones and tests pass fakes. */
export interface CheckoutActions {
  requestChallenge: (slug: string) => Promise<PortalResult<Challenge>>;
  placeOrder: (
    slug: string,
    idempotencyKey: string,
    body: PlaceOrderBody,
    trap: string,
    solved: SolvedChallenge,
  ) => Promise<PortalResult<PublicOrder>>;
}

interface Props {
  slug: string;
  options: CheckoutOptions;
  actions: CheckoutActions;
  /** Solves the bot challenge; tests pass a quick one. */
  solve?: (challenge: Challenge) => Promise<string>;
}

/**
 * The cart and the checkout of a storefront (F3-03, ADR 0162). The buyer adjusts the quantities, chooses pickup or
 * delivery and leaves a name and a phone; a bot challenge solved in the browser and an idempotency key go with the
 * order, so a double click or a retry never places it twice. The prices shown are an estimate: the core charges the
 * catalog's price and holds the stock until the reservation expires.
 */
export function CheckoutForm({ slug, options, actions, solve = solveChallenge }: Props) {
  const router = useRouter();
  const [lines, save] = useCart(slug);
  const [fulfilment, setFulfilment] = useState<Fulfilment>(options.pickupEnabled ? 'pickup' : 'delivery');
  const [contact, setContact] = useState({ name: '', phone: '', email: '', address: '', notes: '' });
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<string[]>([]);
  // One key per cart and contact data: a retry of the same checkout reuses it, any change takes a new one.
  const [key, setKey] = useState<{ key: string; for: string } | null>(null);

  const fee = fulfilment === 'delivery' ? options.deliveryFeeCents : 0;
  const subtotal = cartSubtotalCents(lines);

  function change(next: CartLine[]) {
    setFlagged([]);
    save(next);
  }

  function field(name: keyof typeof contact) {
    return (event: { target: { value: string } }) => setContact({ ...contact, [name]: event.target.value });
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (lines.length === 0) {
      setMessage(orderProblemMessage('empty_cart'));
      return;
    }
    const body: PlaceOrderBody = {
      lines: lines.map((line) => ({ productId: line.productId, quantityMilli: line.quantityMilli })),
      fulfilment,
      contactName: contact.name,
      contactPhone: contact.phone,
      contactEmail: contact.email || null,
      deliveryAddress: fulfilment === 'delivery' ? contact.address : null,
      notes: contact.notes || null,
    };
    const fingerprint = JSON.stringify(body);
    const idempotency = key?.for === fingerprint ? key : { key: uuidv7(), for: fingerprint };
    setKey(idempotency);
    setBusy('Comprobando que no eres un robot…');
    try {
      const challenge = await actions.requestChallenge(slug);
      if (!challenge.ok) {
        setMessage(orderProblemMessage(challenge.problem.code));
        return;
      }
      const solved = { challenge: challenge.value.challenge, solution: await solve(challenge.value) };
      setBusy('Apartando tus productos…');
      const placed = await actions.placeOrder(slug, idempotency.key, body, trap, solved);
      if (!placed.ok) {
        const invalid = placed.problem.fieldErrors.find((error) => error.code === 'invalid')?.field;
        setMessage(invalid ? orderFieldMessage(invalid) : orderProblemMessage(placed.problem.code));
        setFlagged(placed.problem.fieldErrors.filter((error) => error.code === 'product').map((error) => error.field));
        return;
      }
      save([]);
      router.push(`/tienda/${encodeURIComponent(slug)}/pedido/${encodeURIComponent(placed.value.id)}`);
    } finally {
      setBusy(null);
    }
  }

  if (lines.length === 0 && busy === null) {
    return (
      <section className="panel stack" aria-label="Carrito">
        <p>Tu carrito está vacío.</p>
        <p>
          <Link href={`/tienda/${encodeURIComponent(slug)}`}>Ver productos</Link>
        </p>
      </section>
    );
  }

  return (
    <form className="stack" onSubmit={onSubmit} aria-label="Hacer pedido">
      <section className="panel stack" aria-labelledby="cart-heading">
        <h2 id="cart-heading">Tu carrito</h2>
        <ul className="store-cart" aria-label="Productos del carrito">
          {lines.map((line) => (
            <CartRow key={line.productId} line={line} flagged={flagged.includes(line.productId)} onChange={(milli) => change(setQuantity(lines, line.productId, milli))} />
          ))}
        </ul>
        <dl className="store-totals">
          <dt>Subtotal</dt>
          <dd>{formatOrderCents(subtotal)}</dd>
          {fee > 0 && (
            <>
              <dt>Envío</dt>
              <dd>{formatOrderCents(fee)}</dd>
            </>
          )}
          <dt>Total estimado</dt>
          <dd data-testid="cart-total">{formatOrderCents(subtotal + fee)}</dd>
        </dl>
        <p className="field__hint">Precios con IVA incluido. El total final lo confirma la tienda al apartar tu pedido.</p>
      </section>

      <section className="panel stack" aria-labelledby="checkout-heading">
        <h2 id="checkout-heading">Tus datos</h2>
        <fieldset className="field">
          <legend>¿Cómo lo quieres recibir?</legend>
          {options.pickupEnabled && (
            <label className="field--check">
              <input type="radio" name="fulfilment" value="pickup" checked={fulfilment === 'pickup'} onChange={() => setFulfilment('pickup')} />{' '}
              Recoger en tienda
            </label>
          )}
          {options.deliveryEnabled && (
            <label className="field--check">
              <input type="radio" name="fulfilment" value="delivery" checked={fulfilment === 'delivery'} onChange={() => setFulfilment('delivery')} />{' '}
              Entrega a domicilio{options.deliveryFeeCents > 0 ? ` (${formatOrderCents(options.deliveryFeeCents)})` : ' (sin costo)'}
            </label>
          )}
          {fulfilment === 'delivery' && options.deliveryArea && <span className="field__hint">Entregamos en: {options.deliveryArea}</span>}
        </fieldset>
        <div className="form__row">
          <label className="field">
            Tu nombre
            <input name="contactName" value={contact.name} onChange={field('name')} autoComplete="name" maxLength={80} required />
          </label>
          <label className="field">
            Tu teléfono
            <input name="contactPhone" type="tel" inputMode="tel" value={contact.phone} onChange={field('phone')} autoComplete="tel" placeholder="55 1234 5678" required />
          </label>
        </div>
        <label className="field">
          Correo (opcional)
          <input name="contactEmail" type="email" value={contact.email} onChange={field('email')} autoComplete="email" maxLength={120} />
        </label>
        {fulfilment === 'delivery' && (
          <label className="field">
            Dirección de entrega
            <textarea name="deliveryAddress" value={contact.address} onChange={field('address')} autoComplete="street-address" maxLength={300} rows={2} required />
          </label>
        )}
        <label className="field">
          Notas para la tienda (opcional)
          <textarea name="notes" value={contact.notes} onChange={field('notes')} maxLength={500} rows={2} />
        </label>
        <div className="visually-hidden" aria-hidden="true">
          <label htmlFor="checkout-website">No llenes este campo</label>
          <input id="checkout-website" tabIndex={-1} autoComplete="off" value={trap} onChange={(event) => setTrap(event.target.value)} />
        </div>
        <p className="field__hint">
          Al hacer tu pedido apartamos los productos durante {options.reservationMinutes} minutos mientras se paga. La tienda usa tu
          teléfono solo para este pedido.
        </p>
        <div className="form__actions">
          <button type="submit" className="button" disabled={busy !== null}>
            Hacer pedido
          </button>
        </div>
        {busy && (
          <p className="notice" role="status" aria-live="polite">
            {busy}
          </p>
        )}
        {message && (
          <p className="notice notice--danger" role="alert">
            {message}
          </p>
        )}
      </section>
    </form>
  );
}

function CartRow({ line, flagged, onChange }: { line: CartLine; flagged: boolean; onChange: (milli: number) => void }) {
  const [text, setText] = useState(quantityText(line.quantityMilli));
  const [wrong, setWrong] = useState(false);
  const id = `qty-${line.productId}`;
  return (
    <li className={flagged ? 'store-cart__line store-cart__line--flagged' : 'store-cart__line'} data-product-id={line.productId}>
      <span className="store-cart__name">{line.name}</span>
      <span className="field__hint">
        {formatStorefrontPrice(line.unitPriceE4)} {perUnitLabel(line.unit)}
      </span>
      <label htmlFor={id} className="visually-hidden">
        Cantidad de {line.name}
      </label>
      <input
        id={id}
        className="store-cart__qty"
        inputMode={line.unit === 'piece' ? 'numeric' : 'decimal'}
        value={text}
        aria-invalid={wrong}
        onChange={(event) => {
          setText(event.target.value);
          const milli = readQuantity(event.target.value, line.unit);
          setWrong(milli === null);
          if (milli !== null) {
            onChange(milli);
          }
        }}
      />
      <span className="store-cart__amount">{formatOrderCents(cartLineCents(line))}</span>
      <button type="button" className="button button--quiet" onClick={() => onChange(0)} aria-label={`Quitar ${line.name}`}>
        Quitar
      </button>
      {flagged && <span className="field__hint">Ya no alcanza la existencia: baja la cantidad o quítalo.</span>}
    </li>
  );
}
