import Link from 'next/link';
import type { ForecastRow } from '@/lib/analytics/types';

/** Rows drawn at once; the search narrows the rest. */
export const FORECAST_ROWS_SHOWN = 100;

interface ForecastSectionProps {
  rows: ForecastRow[];
  query: string;
  insufficientHistory: boolean;
}

/** «Pronóstico»: expected demand per product for the next weeks, searchable by name (F5-10, ADR 0114). */
export function ForecastSection({ rows, query, insufficientHistory }: ForecastSectionProps) {
  const shown = rows.slice(0, FORECAST_ROWS_SHOWN);
  const weeks = shown[0]?.weeks.map((week) => week.weekStart) ?? [];
  return (
    <section className="stack stack--wide" aria-labelledby="forecast-title">
      <h2 id="forecast-title" className="visually-hidden">
        Pronóstico
      </h2>
      <form className="search" role="search" action="/analytics">
        <input type="hidden" name="tab" value="forecast" />
        <label htmlFor="q" className="visually-hidden">
          Buscar producto en el pronóstico
        </label>
        <input id="q" name="q" type="search" defaultValue={query} placeholder="Nombre del producto" />
        <button type="submit" className="button">
          Buscar
        </button>
        {query && (
          <Link className="button button--quiet" href="/analytics?tab=forecast">
            Limpiar
          </Link>
        )}
      </form>
      {insufficientHistory && (
        <p className="notice" role="status">
          Pronóstico con métodos simples: todavía no hay historia suficiente para el modelo de aprendizaje.
        </p>
      )}
      {shown.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">{query ? `Nada coincide con «${query}»` : 'Sin productos pronosticados'}</p>
          <p className="panel__detail">
            {query ? 'Prueba con otra palabra del nombre.' : 'El pronóstico aparece cuando hay ventas registradas.'}
          </p>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table" aria-label="Pronóstico por producto">
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  {weeks.map((week) => (
                    <th scope="col" key={week} className="table__number">
                      Sem. {week}
                    </th>
                  ))}
                  <th scope="col" className="table__number">
                    Total
                  </th>
                  <th scope="col">Método</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.productId} data-testid="forecast-row">
                    <th scope="row">{row.name}</th>
                    {row.weeks.map((week) => (
                      <td key={week.weekStart} className="mono table__number" title={week.range ? `Rango usual: ${week.range}` : undefined}>
                        {week.quantity}
                      </td>
                    ))}
                    <td className="mono table__number">
                      <strong>{row.total}</strong>
                    </td>
                    <td>{row.method}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > shown.length && (
            <p className="panel__detail">
              Se muestran {shown.length} de {rows.length} productos, los de más demanda. Busca uno para verlo.
            </p>
          )}
        </>
      )}
    </section>
  );
}
