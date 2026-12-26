import type { Metadata } from 'next';
import Link from 'next/link';
import { failureOf, failureText, formatCents, kindLabel, parsePeriod, sourceLabel } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { generateAction } from './actions';
import { Notices } from './notices';
import { PeriodForm } from './period-form';

export const metadata: Metadata = { title: 'Pólizas' };
export const dynamic = 'force-dynamic';

interface EntriesPageProps {
  searchParams: Promise<{ from?: string; to?: string; generated?: string; pending?: string; failed?: string }>;
}

function generatedNotice(generated: string | undefined, pending: string | undefined): string | null {
  if (generated === undefined) {
    return null;
  }
  const created = Number(generated);
  const written = created === 0 ? 'No había pólizas por escribir.' : created === 1 ? 'Se escribió 1 póliza.' : `Se escribieron ${created} pólizas.`;
  return Number(pending) > 0 ? `${written} ${pending} quedaron pendientes; se reintentan solas.` : written;
}

/**
 * The entries (pólizas) of a period, oldest first (F5-12, ADR 0150). Each cut, collection, purchase and supplier
 * payment gets its entry by itself; the button writes the missing ones now.
 */
export default async function EntriesPage({ searchParams }: EntriesPageProps) {
  const params = await searchParams;
  const period = parsePeriod(params.from, params.to);
  const result = await (await getAccountingApi()).entries(period.from, period.to);

  return (
    <>
      <div className="shell__heading shell__heading--split">
        <div>
          <h1>Pólizas</h1>
          <p>
            Cada corte de caja, abono de cliente, compra y pago a proveedor genera su póliza. Una póliza no se borra ni se
            edita: si algo está mal, se reversa con otra.
          </p>
        </div>
        <div className="form__actions">
          <Link className="button button--quiet" href="/accounting/entries/new">
            Capturar póliza
          </Link>
          <form action={generateAction}>
            <button type="submit" className="button">
              Generar pendientes
            </button>
          </form>
        </div>
      </div>

      <Notices ok={generatedNotice(params.generated, params.pending)} failed={params.failed} />
      <PeriodForm action="/accounting" period={period} />

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : result.data.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">Sin pólizas en este periodo</p>
          <p className="panel__detail">Aparecen al cerrar un corte de caja, o al capturar una a mano.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table" aria-label="Pólizas">
            <thead>
              <tr>
                <th>Núm.</th>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Origen</th>
                <th>Concepto</th>
                <th className="table__number">Importe</th>
              </tr>
            </thead>
            <tbody>
              {result.data.map((entry) => (
                <tr key={entry.id} data-testid="entry-row">
                  <td>{entry.number}</td>
                  <td>{entry.date}</td>
                  <td>{kindLabel(entry.kind)}</td>
                  <td>{sourceLabel(entry.source)}</td>
                  <td>
                    <Link className="table__link" href={`/accounting/entries/${entry.id}`}>
                      {entry.description}
                    </Link>
                    {entry.reversedByEntryId && ' (reversada)'}
                  </td>
                  <td className="table__number">{formatCents(entry.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
