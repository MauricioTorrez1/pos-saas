import type { Metadata } from 'next';
import Link from 'next/link';
import { getWebOrdersApi } from '@/lib/server';
import {
  formatOrderCents,
  formatOrderTime,
  fulfilmentLabel,
  orderStatusLabel,
  type OrderStatus,
} from '@/lib/storefront/orders';
import { saveOrderSettingsAction } from './actions';

export const metadata: Metadata = { title: 'Pedidos web' };
export const dynamic = 'force-dynamic';

interface WebOrdersPageProps {
  searchParams: Promise<{ estado?: string; pagina?: string; saved?: string; failed?: string }>;
}

const FILTERS: { status: OrderStatus | null; label: string }[] = [
  { status: null, label: 'Todos' },
  { status: 'awaiting_payment', label: 'Esperando pago' },
  { status: 'paid', label: 'Pagados' },
  { status: 'expired', label: 'Vencidos' },
  { status: 'cancelled', label: 'Cancelados' },
];

const FAILED_TEXTS: Record<string, string> = {
  reservationMinutes: 'El apartado debe durar de 5 a 1,440 minutos.',
  fulfilment: 'Deja al menos una forma de entrega: recoger en tienda o a domicilio.',
  deliveryFee: 'Escribe el costo de envío en pesos, como 50 o 49.90.',
  deliveryArea: 'La zona de entrega puede tener hasta 200 letras.',
  setup: 'Primero configura la tienda en «Tienda en línea».',
  unavailable: 'No pudimos guardar. Intenta de nuevo en unos minutos.',
};

function isStatus(value: string | undefined): value is OrderStatus {
  return FILTERS.some((filter) => filter.status === value);
}

/**
 * The web orders of the storefront and how it takes them (F3-03, F3-04, ADR 0162). The owner sees who ordered, how
 * they want it, the total and until when the stock is held; the detail shows each reservation.
 */
export default async function WebOrdersPage({ searchParams }: WebOrdersPageProps) {
  const params = await searchParams;
  const status = isStatus(params.estado) ? params.estado : null;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.pagina ?? '1', 10) || 1));
  const api = await getWebOrdersApi();
  const [orders, settings] = await Promise.all([api.orders(status, page), api.settings()]);

  return (
    <>
      <div className="shell__heading">
        <h1>Pedidos web</h1>
        <p>
          Lo que tus clientes piden en la tienda en línea. Cada pedido aparta sus productos mientras se paga; si vence sin
          pago, vuelven a la venta solos.
        </p>
      </div>

      {params.saved === 'settings' && (
        <p className="notice notice--ok" role="status">
          Ajustes de pedidos guardados.
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {FAILED_TEXTS[params.failed] ?? FAILED_TEXTS.unavailable}
        </p>
      )}

      <section className="stack" aria-labelledby="web-orders">
        <h2 id="web-orders">Pedidos</h2>
        <nav className="form__row" aria-label="Filtrar pedidos">
          {FILTERS.map((filter) => (
            <Link
              key={filter.label}
              className={filter.status === status ? 'button' : 'button button--quiet'}
              href={filter.status ? `/storefront/pedidos?estado=${filter.status}` : '/storefront/pedidos'}
              aria-current={filter.status === status ? 'page' : undefined}
            >
              {filter.label}
            </Link>
          ))}
        </nav>
        {!orders.ok ? (
          <p className="notice notice--danger" role="alert">
            No pudimos leer los pedidos. Intenta de nuevo en unos minutos.
          </p>
        ) : orders.data.length === 0 ? (
          <p>Todavía no hay pedidos {status ? 'en este estado' : 'en la tienda en línea'}.</p>
        ) : (
          <div className="table-wrap">
            <table className="table" aria-label="Pedidos web">
              <thead>
                <tr>
                  <th scope="col">Hecho</th>
                  <th scope="col">Cliente</th>
                  <th scope="col">Entrega</th>
                  <th scope="col">Total</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Apartado hasta</th>
                </tr>
              </thead>
              <tbody>
                {orders.data.map((order) => (
                  <tr key={order.id} data-testid="web-order">
                    <td>
                      <Link href={`/storefront/pedidos/${order.id}`}>{formatOrderTime(order.placedAt)}</Link>
                    </td>
                    <td>
                      {order.contactName}
                      <br />
                      <span className="field__hint">{order.contactPhone}</span>
                    </td>
                    <td>{fulfilmentLabel(order.fulfilment)}</td>
                    <td>{formatOrderCents(order.totalCents)}</td>
                    <td>{orderStatusLabel(order.status)}</td>
                    <td>{order.status === 'awaiting_payment' ? formatOrderTime(order.expiresAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {orders.ok && (page > 1 || orders.data.length === 50) && (
          <nav className="store__pages" aria-label="Páginas">
            {page > 1 && <Link href={`/storefront/pedidos?${new URLSearchParams({ ...(status ? { estado: status } : {}), pagina: String(page - 1) })}`}>Anterior</Link>}
            {orders.data.length === 50 && (
              <Link href={`/storefront/pedidos?${new URLSearchParams({ ...(status ? { estado: status } : {}), pagina: String(page + 1) })}`}>Siguiente</Link>
            )}
          </nav>
        )}
      </section>

      {settings.ok && (
        <section className="panel stack" aria-labelledby="order-settings">
          <h2 id="order-settings">Cómo recibes pedidos</h2>
          <form action={saveOrderSettingsAction} className="form">
            <div className="form__row">
              <label className="field field--narrow">
                Apartado (minutos)
                <input name="reservationMinutes" inputMode="numeric" defaultValue={settings.data.reservationMinutes} required />
                <span className="field__hint">Cuánto tiempo se guardan los productos mientras se paga. Recomendado: 30.</span>
              </label>
              <label className="field field--narrow">
                Costo de envío
                <input name="deliveryFee" inputMode="decimal" defaultValue={formatOrderCents(settings.data.deliveryFeeCents).slice(1)} />
                <span className="field__hint">En pesos; 0 para envío sin costo.</span>
              </label>
            </div>
            <label className="field field--check">
              <input type="checkbox" name="pickupEnabled" defaultChecked={settings.data.pickupEnabled} /> Recoger en tienda
            </label>
            <label className="field field--check">
              <input type="checkbox" name="deliveryEnabled" defaultChecked={settings.data.deliveryEnabled} /> Entrega a domicilio
            </label>
            <label className="field">
              Zona de entrega
              <input name="deliveryArea" defaultValue={settings.data.deliveryArea ?? ''} maxLength={200} placeholder="Colonia Centro y a 5 km" />
            </label>
            <div className="form__actions">
              <button type="submit" className="button">
                Guardar ajustes de pedidos
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
