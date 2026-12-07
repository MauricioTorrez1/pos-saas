import type { Metadata } from 'next';
import Link from 'next/link';
import { customerFailure } from '@/lib/customers/customer-form';
import { getCustomersApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Clientes' };
export const dynamic = 'force-dynamic';

interface CustomersPageProps {
  searchParams: Promise<{ q?: string | string[]; page?: string | string[]; inactive?: string }>;
}

function first(raw: string | string[] | undefined): string {
  return (Array.isArray(raw) ? raw[0] : raw) ?? '';
}

function pageIndex(raw: string | string[] | undefined): number {
  const value = Number.parseInt(first(raw), 10);
  return Number.isFinite(value) && value > 1 ? value - 1 : 0;
}

function pageHref(query: string, inactive: boolean, page: number): string {
  const params = new URLSearchParams();
  if (query) {
    params.set('q', query);
  }
  if (inactive) {
    params.set('inactive', '1');
  }
  params.set('page', String(page + 1));
  return `/customers?${params.toString()}`;
}

/** The customer list (F2-04): search by name, phone or RFC; the core searches and returns one page. */
export default async function CustomersPage({ searchParams }: CustomersPageProps) {
  const params = await searchParams;
  const query = first(params.q).trim();
  const inactive = params.inactive === '1';
  const page = pageIndex(params.page);
  const api = await getCustomersApi();
  const result = await api.search(query, inactive, page);

  return (
    <>
      <div className="shell__heading shell__heading--split">
        <div>
          <h1>Clientes</h1>
          <p>Busca por nombre, teléfono o RFC. Abre un cliente para ver sus compras y facturas.</p>
        </div>
        <Link className="button" href="/customers/new">
          Nuevo cliente
        </Link>
      </div>

      <form className="search" role="search" action="/customers">
        <label htmlFor="q" className="visually-hidden">
          Buscar clientes
        </label>
        <input id="q" name="q" type="search" defaultValue={query} placeholder="Nombre, teléfono o RFC" autoFocus />
        <label className="check">
          <input type="checkbox" name="inactive" value="1" defaultChecked={inactive} />
          Incluir inactivos y borrados
        </label>
        <button type="submit" className="button">
          Buscar
        </button>
      </form>

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {customerFailure(result).message}
        </p>
      ) : result.data.items.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">{query ? `Nadie coincide con «${query}»` : 'Aún no hay clientes'}</p>
          <p className="panel__detail">Los clientes que se dan de alta en la caja también aparecen aquí.</p>
        </div>
      ) : (
        <>
          <table className="table" aria-label="Clientes">
            <thead>
              <tr>
                <th scope="col">Nombre</th>
                <th scope="col">Teléfono</th>
                <th scope="col">Factura</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {result.data.items.map((customer) => (
                <tr key={customer.id}>
                  <td>
                    <Link href={`/customers/${customer.id}`}>{customer.erased ? 'Cliente borrado' : customer.name}</Link>
                  </td>
                  <td className="mono">{customer.phone ?? '—'}</td>
                  <td>{customer.hasFiscal ? 'Con datos fiscales' : '—'}</td>
                  <td>{customer.erased ? 'Borrado' : customer.active ? 'Activo' : 'Inactivo'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <nav className="shell__nav" aria-label="Páginas de clientes">
            {page > 0 && <Link href={pageHref(query, inactive, page - 1)}>Anterior</Link>}
            {(page + 1) * result.data.size < result.data.total && <Link href={pageHref(query, inactive, page + 1)}>Siguiente</Link>}
          </nav>
        </>
      )}
    </>
  );
}
