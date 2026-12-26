import { formatCents } from '@pos-saas/money';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ReviewDiscrepancyForm } from '@/components/promotions/review-discrepancy-form';
import {
  describeRule,
  formatDifference,
  formatMoment,
  parseDiscrepancyFilter,
  registerOptions,
  STATE_LABELS,
} from '@/lib/promotions/discrepancies';
import type { Discrepancy } from '@/lib/promotions/promotions-api';
import { getPromotionsApi } from '@/lib/server';
import { reviewDiscrepancyAction } from '../actions';

export const metadata: Metadata = { title: 'Ventas con descuento distinto' };
export const dynamic = 'force-dynamic';

interface DiscrepanciesPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** One flagged sale: what the register took off each line and what the rules in force give, rule by rule. */
function DiscrepancyCard({ sale }: { sale: Discrepancy }) {
  const expected = sale.expectedDiscountCents;
  return (
    <article className="panel stack" data-testid="discrepancy">
      <div className="shell__heading shell__heading--split">
        <div>
          <h2>
            Venta {sale.folio} · {sale.registerName ?? 'Caja sin nombre'}
          </h2>
          <p className="table__hint">Cobrada el {formatMoment(sale.completedAt)}</p>
        </div>
        <p>
          Descontó <strong>{formatCents(sale.appliedDiscountCents)}</strong>
          {expected === null ? (
            <> · no se pudo revisar con las reglas</>
          ) : (
            <>
              {' '}
              · las reglas dan <strong>{formatCents(expected)}</strong> ({formatDifference(sale.appliedDiscountCents, expected)})
            </>
          )}
        </p>
      </div>
      {sale.reason === 'could_not_revalidate' ? (
        <p className="notice">
          El sistema central no pudo calcular las promociones de esta venta{sale.error ? `: ${sale.error}` : ''}. Revísala a mano.
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Renglón</th>
                <th scope="col">Aplicó la caja</th>
                <th scope="col">Dan las reglas</th>
                <th scope="col" className="table__number">
                  Descuento caja
                </th>
                <th scope="col" className="table__number">
                  Descuento reglas
                </th>
                <th scope="col" className="table__number">
                  Diferencia
                </th>
              </tr>
            </thead>
            <tbody>
              {sale.lines.map((line) => (
                <tr key={line.lineId} data-testid="discrepancy-line">
                  <td>
                    <span className="table__strong">{line.productName ?? 'Renglón'}</span>
                    {line.lineNumber !== null && <span className="table__hint"> · renglón {line.lineNumber}</span>}
                  </td>
                  <td>{line.appliedRules.length === 0 ? 'Ninguna' : line.appliedRules.map(describeRule).join(', ')}</td>
                  <td>{line.expectedRules.length === 0 ? 'Ninguna' : line.expectedRules.map(describeRule).join(', ')}</td>
                  <td className="table__number">{formatCents(line.appliedDiscountCents)}</td>
                  <td className="table__number">{formatCents(line.expectedDiscountCents)}</td>
                  <td className="table__number">{formatDifference(line.appliedDiscountCents, line.expectedDiscountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sale.review ? (
        <p className="notice notice--ok" data-testid="discrepancy-review">
          Revisada el {formatMoment(sale.review.reviewedAt)}
          {sale.review.reviewerName ? ` por ${sale.review.reviewerName}` : ''}
          {sale.review.note ? `: «${sale.review.note}»` : '.'}
        </p>
      ) : (
        <ReviewDiscrepancyForm folio={sale.folio} review={reviewDiscrepancyAction.bind(null, sale.id)} />
      )}
    </article>
  );
}

/**
 * «Ventas con descuento distinto» (ADR 0147): the sales whose promotion discount the core did not confirm when it
 * checked them again with the rules of their moment (ADR 0144). The sale stands as charged; the owner looks at why and
 * marks it as reviewed.
 */
export default async function DiscrepanciesPage({ searchParams }: DiscrepanciesPageProps) {
  const filter = parseDiscrepancyFilter(await searchParams);
  const api = await getPromotionsApi();
  const [result, everyState] = await Promise.all([
    api.listDiscrepancies(filter),
    api.listDiscrepancies({ from: filter.from, to: filter.to, state: 'all' }),
  ]);
  const registers = everyState.ok ? registerOptions(everyState.data) : [];
  const linkTo = (state: string) => {
    const query = new URLSearchParams({ state });
    for (const [key, value] of [['from', filter.from], ['to', filter.to], ['register', filter.registerId]] as const) {
      if (value) {
        query.set(key, value);
      }
    }
    return `/promotions/discrepancies?${query.toString()}`;
  };

  return (
    <>
      <div className="shell__heading">
        <h1>Ventas con descuento distinto</h1>
        <p>
          Ventas en las que la caja descontó algo distinto de lo que dan tus promociones. La venta queda como se cobró; aquí
          ves por qué y la marcas como revisada.
        </p>
      </div>

      <form className="form__row form__row--tight" method="get" aria-label="Filtrar ventas">
        <input type="hidden" name="state" value={filter.state} />
        <div className="field">
          <label htmlFor="discrepancy-from">Desde</label>
          <input id="discrepancy-from" type="date" name="from" defaultValue={filter.from ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="discrepancy-to">Hasta</label>
          <input id="discrepancy-to" type="date" name="to" defaultValue={filter.to ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="discrepancy-register">Caja</label>
          <select id="discrepancy-register" name="register" defaultValue={filter.registerId ?? ''}>
            <option value="">Todas las cajas</option>
            {registers.map((register) => (
              <option key={register.id} value={register.id}>
                {register.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="button button--quiet">
          Filtrar
        </button>
      </form>

      <nav className="shell__nav" aria-label="Filtrar por revisión">
        {Object.entries(STATE_LABELS).map(([state, label]) => (
          <Link key={state} href={linkTo(state)} aria-current={filter.state === state ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {result.status === 403
            ? 'Solo el dueño puede revisar estas ventas.'
            : 'El sistema central no respondió. Intenta de nuevo en un momento.'}
        </p>
      ) : result.data.length === 0 ? (
        <div className="panel stack" data-testid="discrepancies-empty">
          <p className="panel__value">{filter.state === 'pending' ? 'Nada por revisar' : 'No hay ventas'}</p>
          <p className="panel__detail">Todas las promociones cobradas coinciden con tus reglas en estos filtros.</p>
        </div>
      ) : (
        <div className="stack stack--wide">
          {result.data.map((sale) => (
            <DiscrepancyCard key={sale.id} sale={sale} />
          ))}
        </div>
      )}
    </>
  );
}
