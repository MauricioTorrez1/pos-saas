import type { Metadata } from 'next';
import { businessToday } from '@/lib/branches/branches';
import { quantityText, reportRange } from '@/lib/business/business';
import { getBusinessApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Ventas con receta' };
export const dynamic = 'force-dynamic';

interface ControlledSalesPageProps {
  searchParams: Promise<{ from?: string; to?: string; failed?: string }>;
}

/**
 * Every product sold with a medical prescription over a range of days (F4-21, ADR 0158): who prescribed it, the license,
 * the date and whether the paper was kept, for the book the pharmacy must keep. Only the owner sees it.
 */
export default async function ControlledSalesPage({ searchParams }: ControlledSalesPageProps) {
  const params = await searchParams;
  const range = reportRange(params.from, params.to, businessToday());
  const result = await (await getBusinessApi()).controlledSales(range.from, range.to);
  const download = `/business/controlled-sales/export?${new URLSearchParams(range)}`;
  return (
    <>
      <div className="shell__heading">
        <h1>Ventas con receta</h1>
        <p>Cada medicamento vendido con receta, con el médico, su cédula y si la receta se retuvo.</p>
      </div>
      <form className="form form--inline" aria-label="Periodo">
        <label className="field">
          <span>Desde</span>
          <input type="date" name="from" defaultValue={range.from} />
        </label>
        <label className="field">
          <span>Hasta</span>
          <input type="date" name="to" defaultValue={range.to} />
        </label>
        <button type="submit" className="button button--quiet">
          Ver
        </button>
        <a className="button" href={download}>
          Descargar CSV
        </a>
      </form>
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          No se pudo descargar. Intenta de nuevo en un momento.
        </p>
      )}
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          No pudimos leer las ventas. Intenta de nuevo en un momento.
        </p>
      ) : result.data.length === 0 ? (
        <p>No hay ventas con receta en este periodo.</p>
      ) : (
        <table className="table" aria-label="Ventas con receta">
          <thead>
            <tr>
              <th scope="col">Día</th>
              <th scope="col">Venta</th>
              <th scope="col">Producto</th>
              <th scope="col">Cantidad</th>
              <th scope="col">Médico</th>
              <th scope="col">Cédula</th>
              <th scope="col">Receta</th>
              <th scope="col">Retenida</th>
            </tr>
          </thead>
          <tbody>
            {result.data.map((sale) => (
              <tr key={`${sale.saleId}-${sale.productId}-${sale.quantityMilli}`} data-testid="controlled-sale">
                <td>{sale.businessDate}</td>
                <td>
                  {sale.registerCode}-{sale.folio}
                </td>
                <td>{sale.productName}</td>
                <td>{quantityText(sale.quantityMilli, sale.unit)}</td>
                <td>{sale.doctorName}</td>
                <td>{sale.doctorLicense}</td>
                <td>
                  {sale.issuedOn}
                  {sale.folioOnRx ? ` · ${sale.folioOnRx}` : ''}
                </td>
                <td>{sale.retained ? 'Sí' : 'No'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
