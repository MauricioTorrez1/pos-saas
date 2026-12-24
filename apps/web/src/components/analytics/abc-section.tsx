import Link from 'next/link';
import { formatCents } from '@/lib/invoicing/messages';
import { formatDay } from '@/lib/analytics/mapping';
import type { AbcRowView, RawAbcReport } from '@/lib/analytics/types';

/** Rows drawn at once, the biggest contributors first. */
export const ABC_ROWS_SHOWN = 150;

interface AbcSectionProps {
  summary: RawAbcReport['summary'];
  rows: AbcRowView[];
}

/**
 * «ABC»: products by how much they contribute (A: the first 80 %, B: the next 15 %, C: the rest), with their share and
 * their inventory turnover (F5-11, ADR 0116). Without a cost, a product has no class by profit; the switch to revenue
 * classifies them all.
 */
export function AbcSection({ summary, rows }: AbcSectionProps) {
  const byProfit = summary.metric === 'gross_profit';
  const coverage = summary.cost_coverage;
  const shown = rows.slice(0, ABC_ROWS_SHOWN);
  return (
    <section className="stack stack--wide" aria-labelledby="abc-title">
      <div className="analytics__card-head">
        <h2 id="abc-title" className="visually-hidden">
          Clasificación ABC
        </h2>
        <p className="panel__detail">
          Últimos {summary.window.days} días, del {formatDay(summary.window.start)} al {formatDay(summary.window.end)}, por{' '}
          {byProfit ? 'utilidad bruta' : 'venta'}.
        </p>
        <nav className="analytics__switch" aria-label="Medir por">
          <Link href="/analytics?tab=abc&metric=gross_profit" aria-current={byProfit ? 'page' : undefined}>
            Por utilidad
          </Link>
          <Link href="/analytics?tab=abc&metric=revenue" aria-current={byProfit ? undefined : 'page'}>
            Por venta
          </Link>
        </nav>
      </div>
      <dl className="figures">
        {(['A', 'B', 'C'] as const).map((label) => (
          <div key={label}>
            <dt>Clase {label}</dt>
            <dd>
              {summary.abc[label].products}
              <span className="analytics__figure-unit"> · {formatCents(summary.abc[label].metric_cents)}</span>
            </dd>
          </div>
        ))}
        <div>
          <dt>Sin clase</dt>
          <dd>{summary.abc.unclassified}</dd>
        </div>
        <div>
          <dt>Rotación de la tienda</dt>
          <dd>{summary.turnover.turnover === null ? '—' : summary.turnover.turnover.toFixed(2)}</dd>
        </div>
      </dl>
      {coverage.products_without_cost > 0 && (
        <p className="notice" role="status" data-testid="missing-costs">
          {coverage.products_without_cost === 1 ? '1 producto no tiene' : `${coverage.products_without_cost} productos no tienen`}{' '}
          costo y suman el {coverage.revenue_without_cost_pct.toFixed(1)} %
          de la venta ({formatCents(coverage.revenue_without_cost_cents)}).{' '}
          {byProfit ? (
            <>
              Sin costo no se sabe su utilidad, así que quedan sin clase.{' '}
              <Link href="/analytics?tab=abc&metric=revenue">Ver la clasificación por venta</Link> o captura sus costos en
              el catálogo.
            </>
          ) : (
            'Su rotación no se puede calcular hasta que tengan costo.'
          )}
        </p>
      )}
      {shown.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">Sin productos para clasificar</p>
          <p className="panel__detail">La clasificación aparece cuando hay ventas en la ventana.</p>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table" aria-label="Productos por clase ABC">
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  <th scope="col">Clase</th>
                  <th scope="col" className="table__number">
                    Aportación
                  </th>
                  <th scope="col" className="table__number">
                    Venta
                  </th>
                  <th scope="col" className="table__number">
                    Utilidad
                  </th>
                  <th scope="col" className="table__number">
                    Vendido
                  </th>
                  <th scope="col" className="table__number">
                    Rotación
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.productId} data-testid="abc-row">
                    <th scope="row">
                      {row.name}
                      {row.missingCost && <span className="table__hint">Sin costo</span>}
                    </th>
                    <td>
                      <span className={`pill analytics__class analytics__class--${row.abcClass.length === 1 ? row.abcClass : 'none'}`}>
                        {row.abcClass}
                      </span>
                    </td>
                    <td className="mono table__number">{row.share}</td>
                    <td className="mono table__number">{row.revenue}</td>
                    <td className="mono table__number">{row.grossProfit}</td>
                    <td className="mono table__number">{row.sold}</td>
                    <td className="mono table__number">{row.turnover}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > shown.length && (
            <p className="panel__detail">
              Se muestran {shown.length} de {rows.length} productos, los que más aportan.
            </p>
          )}
        </>
      )}
    </section>
  );
}
