import type { Metadata } from 'next';
import Link from 'next/link';
import { failureMessage } from '@/lib/catalog/core-api';
import { statusLabel } from '@/lib/repair-status/repair-status';
import { getRepairsApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Reparaciones' };
export const dynamic = 'force-dynamic';

const DATE_TIME = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });

interface RepairsPageProps {
  searchParams: Promise<{ q?: string; page?: string }>;
}

function pageIndex(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 1 ? value - 1 : 0;
}

/** The repair orders of the business, newest first, searched by folio, customer or phone (ADR 0167). */
export default async function RepairsPage({ searchParams }: RepairsPageProps) {
  const flags = await searchParams;
  const query = (flags.q ?? '').slice(0, 100);
  const page = pageIndex(flags.page);
  const result = await (await getRepairsApi()).search(query, page);
  const link = (target: number) => `/repairs?${new URLSearchParams({ ...(query ? { q: query } : {}), page: String(target) }).toString()}`;

  return (
    <>
      <div className="shell__heading">
        <h1>Reparaciones</h1>
        <p>Los equipos que la caja recibió para reparar y en qué van.</p>
      </div>
      <form className="panel stack" method="get" action="/repairs" role="search">
        <label htmlFor="repair-search">Buscar por folio, cliente o teléfono</label>
        <input id="repair-search" name="q" defaultValue={query} maxLength={100} />
        <button type="submit" className="button">
          Buscar
        </button>
      </form>
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureMessage(result, 'No pudimos cargar las reparaciones. Intenta de nuevo.')}
        </p>
      ) : result.data.items.length === 0 ? (
        <p className="panel">{query ? 'Ninguna reparación coincide con la búsqueda.' : 'Todavía no hay reparaciones.'}</p>
      ) : (
        <>
          <table className="table" aria-label="Órdenes de reparación">
            <thead>
              <tr>
                <th scope="col">Folio</th>
                <th scope="col">Cliente</th>
                <th scope="col">Equipo</th>
                <th scope="col">Estado</th>
                <th scope="col">Recibido</th>
              </tr>
            </thead>
            <tbody>
              {result.data.items.map((order) => (
                <tr key={order.id} data-testid="repair-row">
                  <td className="mono">
                    <Link href={`/repairs/${order.id}`}>{order.folio}</Link>
                  </td>
                  <td>{order.customerName}</td>
                  <td>{order.device}</td>
                  <td>{statusLabel(order.status)}</td>
                  <td>{DATE_TIME.format(new Date(order.receivedAt))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <nav className="shell__nav" aria-label="Páginas de reparaciones">
            {page > 0 && <Link href={link(page)}>Anterior</Link>}
            {(page + 1) * result.data.size < result.data.total && <Link href={link(page + 2)}>Siguiente</Link>}
          </nav>
        </>
      )}
    </>
  );
}
