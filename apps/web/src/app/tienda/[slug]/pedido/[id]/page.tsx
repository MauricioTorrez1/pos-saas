import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { StorefrontShell, StorefrontUnavailable } from '@/components/storefront/storefront-parts';
import { loadConfig } from '@/lib/config';
import { visitorAddress } from '@/lib/self-invoice/rate-limit';
import { quantityText } from '@/lib/storefront/cart';
import { fetchPublicOrder, formatOrderCents, formatOrderTime, fulfilmentLabel, orderStatusLabel, type PublicOrder } from '@/lib/storefront/orders';
import { formatStorefrontPrice, isProductId, isStorefrontSlug, perUnitLabel } from '@/lib/storefront/storefront';
import { createPublicStorefrontApi } from '@/lib/storefront/storefront-api';
import { storefrontVisits } from '@/lib/storefront/storefront-form';

interface OrderPageProps {
  params: Promise<{ slug: string; id: string }>;
}

export const metadata: Metadata = { title: { absolute: 'Tu pedido' }, robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

function statusText(order: PublicOrder): string {
  switch (order.status) {
    case 'awaiting_payment':
      return `Apartamos tus productos hasta el ${formatOrderTime(order.expiresAt)}. La tienda te contactará para el pago; si no se paga a tiempo, el pedido vence y los productos vuelven a la venta.`;
    case 'paid':
      return order.fulfilment === 'delivery'
        ? 'Tu pago quedó registrado. La tienda te contactará para la entrega.'
        : 'Tu pago quedó registrado. Te avisaremos cuando puedas pasar a recogerlo.';
    case 'expired':
      return 'El pedido venció sin pago y los productos volvieron a la venta. Puedes hacer un pedido nuevo.';
    default:
      return 'El pedido se canceló. Si tienes dudas, comunícate con la tienda.';
  }
}

/**
 * The page of a placed order (F3-03, F3-04, ADR 0162): what was ordered, the total and until when the stock is held.
 * Its address is the link the buyer keeps; it never shows the phone, the email or the address.
 */
export default async function StorefrontOrderPage({ params }: OrderPageProps) {
  const { slug, id } = await params;
  if (!isStorefrontSlug(slug) || !isProductId(id)) {
    notFound();
  }
  if (!storefrontVisits.tryAcquire(visitorAddress(await headers()))) {
    return <StorefrontUnavailable reason="busy" />;
  }
  const coreApiUrl = loadConfig().coreApiUrl;
  const [front, found] = await Promise.all([createPublicStorefrontApi(coreApiUrl).storefront(slug), fetchPublicOrder(coreApiUrl, slug, id)]);
  if (!front.ok) {
    if (front.reason === 'not_found') {
      notFound();
    }
    return <StorefrontUnavailable reason={front.reason} />;
  }
  if (!found.ok) {
    if (found.problem.code === 'order_not_found' || found.problem.code === 'storefront_not_found') {
      notFound();
    }
    return <StorefrontUnavailable reason={found.problem.code === 'too_many_requests' ? 'busy' : 'unavailable'} />;
  }
  const order = found.value;
  return (
    <StorefrontShell slug={front.data.slug} name={front.data.name}>
      <section className="panel stack" aria-labelledby="order-heading">
        <h1 id="order-heading">Pedido de {order.contactName}</h1>
        <p className={`store-badge store-badge--${order.status === 'awaiting_payment' || order.status === 'paid' ? 'in_stock' : 'out_of_stock'}`}>
          {orderStatusLabel(order.status)}
        </p>
        <p>{statusText(order)}</p>
        {order.status === 'awaiting_payment' && order.paymentUrl && (
          <p>
            <a className="button" href={order.paymentUrl} rel="noopener noreferrer">
              Pagar en línea
            </a>
          </p>
        )}
        <p className="field__hint">
          {fulfilmentLabel(order.fulfilment)} · Pedido hecho el {formatOrderTime(order.placedAt)} · Guarda esta página para consultarlo.
        </p>
        <table className="table" aria-label="Productos del pedido">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col">Cantidad</th>
              <th scope="col">Precio</th>
              <th scope="col">Importe</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.productId}>
                <td>{line.name}</td>
                <td>{quantityText(line.quantityMilli)}</td>
                <td>
                  {formatStorefrontPrice(line.unitPriceE4)} {perUnitLabel(line.unit)}
                </td>
                <td>{formatOrderCents(line.lineTotalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="store-totals">
          <dt>Subtotal</dt>
          <dd>{formatOrderCents(order.subtotalCents)}</dd>
          {order.deliveryFeeCents > 0 && (
            <>
              <dt>Envío</dt>
              <dd>{formatOrderCents(order.deliveryFeeCents)}</dd>
            </>
          )}
          <dt>Total</dt>
          <dd data-testid="order-total">{formatOrderCents(order.totalCents)}</dd>
        </dl>
        <p>
          <Link href={`/tienda/${encodeURIComponent(front.data.slug)}`}>Seguir viendo productos</Link>
        </p>
      </section>
    </StorefrontShell>
  );
}
