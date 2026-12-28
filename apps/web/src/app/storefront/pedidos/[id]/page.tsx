import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getWebOrdersApi } from '@/lib/server';
import { quantityText } from '@/lib/storefront/cart';
import {
  formatOrderCents,
  formatOrderTime,
  fulfilmentLabel,
  orderStatusLabel,
  reservationLabel,
  saleFolioLabel,
} from '@/lib/storefront/orders';
import { formatStorefrontPrice, perUnitLabel } from '@/lib/storefront/storefront';
import { cancelWebOrderAction } from '../actions';

export const metadata: Metadata = { title: 'Pedido web' };
export const dynamic = 'force-dynamic';

interface WebOrderPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; failed?: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One web order with what the owner needs to serve it: the buyer's contact, the lines and each reservation with its
 * state (F3-03, F3-04, ADR 0162). An order waiting for payment can be cancelled, which gives its stock back.
 */
export default async function WebOrderPage({ params, searchParams }: WebOrderPageProps) {
  const { id } = await params;
  const query = await searchParams;
  if (!UUID.test(id)) {
    notFound();
  }
  const found = await (await getWebOrdersApi()).order(id);
  if (!found.ok) {
    if (found.status === 404) {
      notFound();
    }
    return (
      <p className="notice notice--danger" role="alert">
        No pudimos leer el pedido. Intenta de nuevo en unos minutos.
      </p>
    );
  }
  const order = found.data;
  const { summary } = order;
  return (
    <>
      <div className="shell__heading">
        <p>
          <Link href="/storefront/pedidos">← Pedidos web</Link>
        </p>
        <h1>Pedido de {summary.contactName}</h1>
        <p>
          {orderStatusLabel(summary.status)} · {fulfilmentLabel(summary.fulfilment)} · Hecho el {formatOrderTime(summary.placedAt)}
        </p>
      </div>

      {query.saved === 'cancelled' && (
        <p className="notice notice--ok" role="status">
          Pedido cancelado. Sus productos volvieron a la venta.
        </p>
      )}
      {query.failed && (
        <p className="notice notice--danger" role="alert">
          {query.failed === 'closed' ? 'Solo se cancela un pedido que espera pago.' : 'No pudimos cancelar. Intenta de nuevo.'}
        </p>
      )}

      <section className="panel stack" aria-labelledby="order-contact">
        <h2 id="order-contact">Cliente</h2>
        <dl className="store-totals">
          <dt>Teléfono</dt>
          <dd>{summary.contactPhone}</dd>
          {order.contactEmail && (
            <>
              <dt>Correo</dt>
              <dd>{order.contactEmail}</dd>
            </>
          )}
          {order.deliveryAddress && (
            <>
              <dt>Dirección</dt>
              <dd>{order.deliveryAddress}</dd>
            </>
          )}
        </dl>
        {order.notes && <p>Notas: {order.notes}</p>}
      </section>

      <section className="panel stack" aria-labelledby="order-lines">
        <h2 id="order-lines">Productos y apartados</h2>
        <div className="table-wrap">
          <table className="table" aria-label="Productos del pedido">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Cantidad</th>
                <th scope="col">Precio</th>
                <th scope="col">Importe</th>
                <th scope="col">Apartado</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((line) => {
                const reservation = order.reservations.find((candidate) => candidate.productId === line.productId);
                return (
                  <tr key={line.productId} data-testid="web-order-line">
                    <td>{line.name}</td>
                    <td>{quantityText(line.quantityMilli)}</td>
                    <td>
                      {formatStorefrontPrice(line.unitPriceE4)} {perUnitLabel(line.unit)}
                    </td>
                    <td>{formatOrderCents(line.lineTotalCents)}</td>
                    <td>
                      {reservation ? reservationLabel(reservation) : '—'}
                      {reservation?.state === 'active' && summary.status === 'awaiting_payment' && (
                        <span className="field__hint"> hasta el {formatOrderTime(reservation.expiresAt)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
          <dd>{formatOrderCents(summary.totalCents)}</dd>
        </dl>
        <p className="field__hint">
          Pago: {order.paymentProvider === 'fake' ? 'sin cobro en línea todavía; cobra al entregar o por transferencia' : order.paymentProvider}
          {order.paidAt ? ` · pagado el ${formatOrderTime(order.paidAt)}` : ''}
        </p>
      </section>

      {order.sale && (
        <section className="panel stack" aria-labelledby="order-sale">
          <h2 id="order-sale">Venta</h2>
          <p>
            El pago se registró como la venta{' '}
            <Link href={`/storefront/pedidos/${summary.id}/venta`} data-testid="web-order-sale-link">
              {saleFolioLabel(order.sale)}
            </Link>{' '}
            de la tienda en línea por {formatOrderCents(order.sale.totalCents)}. Ya salió del inventario y cuenta en tus reportes.
          </p>
        </section>
      )}
      {summary.status === 'paid' && !order.sale && (
        <p className="notice" role="status">
          Pagado. Estamos registrando su venta; recarga en unos segundos.
        </p>
      )}

      {summary.status === 'awaiting_payment' && (
        <form action={cancelWebOrderAction}>
          <input type="hidden" name="orderId" value={summary.id} />
          <button type="submit" className="button button--danger">
            Cancelar pedido y liberar productos
          </button>
        </form>
      )}
    </>
  );
}
