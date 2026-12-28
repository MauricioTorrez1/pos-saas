import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getWebOrdersApi } from '@/lib/server';
import { quantityText } from '@/lib/storefront/cart';
import { formatOrderCents, saleFolioLabel, salePaymentLabel, saleTaxLabel } from '@/lib/storefront/orders';
import { formatStorefrontPrice, perUnitLabel } from '@/lib/storefront/storefront';

export const metadata: Metadata = { title: 'Venta del pedido web' };
export const dynamic = 'force-dynamic';

interface WebOrderSalePageProps {
  params: Promise<{ id: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The sale a paid web order became (F3-06, ADR 0165): its folio in the register of the online shop, the VAT of each
 * line as the invoice will read it, and the payment the provider confirmed. Read only: a sale never changes.
 */
export default async function WebOrderSalePage({ params }: WebOrderSalePageProps) {
  const { id } = await params;
  if (!UUID.test(id)) {
    notFound();
  }
  const found = await (await getWebOrdersApi()).sale(id);
  if (!found.ok) {
    if (found.status === 404) {
      notFound();
    }
    return (
      <p className="notice notice--danger" role="alert">
        No pudimos leer la venta. Intenta de nuevo en unos minutos.
      </p>
    );
  }
  const sale = found.data;
  return (
    <>
      <div className="shell__heading">
        <p>
          <Link href={`/storefront/pedidos/${id}`}>← Pedido web</Link>
        </p>
        <h1>Venta {saleFolioLabel(sale)}</h1>
        <p>Tienda en línea · Cuenta el {sale.businessDate}</p>
      </div>

      <section className="panel stack" aria-labelledby="sale-lines">
        <h2 id="sale-lines">Productos</h2>
        <div className="table-wrap">
          <table className="table" aria-label="Productos de la venta">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Cantidad</th>
                <th scope="col">Precio</th>
                <th scope="col">IVA</th>
                <th scope="col">Base</th>
                <th scope="col">Impuesto</th>
                <th scope="col">Importe</th>
              </tr>
            </thead>
            <tbody>
              {sale.lines.map((line, index) => (
                <tr key={index} data-testid="web-sale-line">
                  <td>{line.productName}</td>
                  <td>{quantityText(line.quantityMilli)}</td>
                  <td>
                    {formatStorefrontPrice(line.unitPriceE4)} {perUnitLabel(line.unit)}
                  </td>
                  <td>{saleTaxLabel(line)}</td>
                  <td>{formatOrderCents(line.subtotalCents)}</td>
                  <td>{formatOrderCents(line.taxCents)}</td>
                  <td>{formatOrderCents(line.lineTotalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="store-totals">
          <dt>Subtotal</dt>
          <dd>{formatOrderCents(sale.subtotalCents)}</dd>
          <dt>IVA</dt>
          <dd>{formatOrderCents(sale.taxCents)}</dd>
          <dt>Total</dt>
          <dd data-testid="web-sale-total">{formatOrderCents(sale.totalCents)}</dd>
        </dl>
      </section>

      <section className="panel stack" aria-labelledby="sale-payments">
        <h2 id="sale-payments">Pago</h2>
        <ul>
          {sale.payments.map((payment, index) => (
            <li key={index}>
              {salePaymentLabel(payment.method)}: {formatOrderCents(payment.amountCents)}
              {payment.reference ? ` · referencia ${payment.reference}` : ''}
            </li>
          ))}
        </ul>
        <p className="field__hint">El envío, si lo hubo, queda en el pedido y no forma parte de esta venta.</p>
      </section>
    </>
  );
}
