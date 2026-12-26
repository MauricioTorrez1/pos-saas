import type { Metadata } from 'next';
import { formatCents } from '@/lib/alerts/alerts';
import { branchFailureOf, branchFailureText, businessToday, summaryRange } from '@/lib/branches/branches';
import { getBranchesApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Resumen por sucursal' };
export const dynamic = 'force-dynamic';

interface SummaryPageProps {
  searchParams: Promise<{ from?: string; to?: string }>;
}

/** Sales, returns and cuts of each branch and of the whole business over a range of business days (F4-05). */
export default async function SummaryPage({ searchParams }: SummaryPageProps) {
  const params = await searchParams;
  const range = summaryRange(params.from, params.to, businessToday());
  const api = await getBranchesApi();
  const [branches, summary] = await Promise.all([api.list(), api.summary(range.from, range.to)]);
  const names = new Map(branches.ok ? branches.data.map((branch) => [branch.id, branch.name]) : []);

  return (
    <>
      <div className="shell__heading">
        <h1>Resumen por sucursal</h1>
        <p>Ventas, devoluciones y cortes de cada sucursal y del negocio completo, por día de negocio.</p>
      </div>
      <form method="get" className="form form--inline">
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
      </form>
      {!summary.ok ? (
        <p className="notice notice--danger" role="alert">
          {summary.status === 422 ? 'Elige un rango de hasta un año.' : branchFailureText(branchFailureOf(summary.status))}
        </p>
      ) : (
        <table className="table table-wrap" aria-label="Resumen por sucursal">
          <thead>
            <tr>
              <th scope="col">Sucursal</th>
              <th scope="col">Ventas</th>
              <th scope="col">Vendido</th>
              <th scope="col">Devuelto</th>
              <th scope="col">Cortes</th>
              <th scope="col">Diferencia en cortes</th>
            </tr>
          </thead>
          <tbody>
            {[...summary.data.branches, summary.data.total].map((figures, index) => (
              <tr key={figures.branchId ?? 'total'} data-testid={index === summary.data.branches.length ? 'summary-total' : 'summary-row'}>
                <th scope="row">{figures.branchId === null ? 'Todo el negocio' : (names.get(figures.branchId) ?? 'Sucursal')}</th>
                <td>{figures.salesCount}</td>
                <td>{formatCents(figures.salesCents)}</td>
                <td>{formatCents(figures.returnsCents)}</td>
                <td>{figures.cutsCount}</td>
                <td>{formatCents(figures.cutDifferenceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
