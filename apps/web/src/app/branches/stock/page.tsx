import type { Metadata } from 'next';
import { branchFailureOf, branchFailureText, formatMilli } from '@/lib/branches/branches';
import { getBranchesApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Existencias por sucursal' };
export const dynamic = 'force-dynamic';

interface StockPageProps {
  searchParams: Promise<{ q?: string }>;
}

/**
 * The stock of each product in each branch, what is on its way between branches and the whole business (F4-05,
 * ADR 0151). Every number is the sum of the movements of the ledger; none is stored.
 */
export default async function StockPage({ searchParams }: StockPageProps) {
  const params = await searchParams;
  const query = (params.q ?? '').trim().slice(0, 100);
  const api = await getBranchesApi();
  const [branches, stock] = await Promise.all([api.list(), api.stock(query === '' ? null : query)]);

  return (
    <>
      <div className="shell__heading">
        <h1>Existencias por sucursal</h1>
        <p>Lo que hay de cada producto en cada sucursal, lo que va en camino en un traspaso y el total del negocio.</p>
      </div>
      <form method="get" className="form form--inline" role="search">
        <label className="field">
          <span>Buscar producto</span>
          <input name="q" defaultValue={query} maxLength={100} />
        </label>
        <button type="submit" className="button button--quiet">
          Buscar
        </button>
      </form>
      {!branches.ok || !stock.ok ? (
        <p className="notice notice--danger" role="alert">
          {branchFailureText(branchFailureOf(!branches.ok ? branches.status : !stock.ok ? stock.status : 0))}
        </p>
      ) : stock.data.length === 0 ? (
        <p className="panel">Ningún producto tiene movimientos{query ? ' con ese nombre' : ''}.</p>
      ) : (
        <table className="table table-wrap" aria-label="Existencias por sucursal">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              {branches.data.map((branch) => (
                <th key={branch.id} scope="col">
                  {branch.name}
                </th>
              ))}
              <th scope="col">En camino</th>
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {stock.data.map((product) => (
              <tr key={product.productId}>
                <th scope="row">{product.name ?? 'Producto sin nombre'}</th>
                {branches.data.map((branch) => (
                  <td key={branch.id}>{formatMilli(product.byBranchMilli[branch.id] ?? 0, product.unit)}</td>
                ))}
                <td>{formatMilli(product.inTransitMilli, product.unit)}</td>
                <td>{formatMilli(product.totalMilli, product.unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
