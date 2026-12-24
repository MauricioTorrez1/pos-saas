import { formatCents } from '@/lib/invoicing/messages';
import type { RawSlowMoverReport, SlowMoverView } from '@/lib/analytics/types';

interface SlowMoversSectionProps {
  summary: RawSlowMoverReport['summary'];
  rows: SlowMoverView[];
}

/**
 * «Lento movimiento»: products with stock that do not sell, the most money tied up first, each with its reason and,
 * when the service wrote it, an explanation in Spanish (F5-03, F5-07, ADR 0116, ADR 0120).
 */
export function SlowMoversSection({ summary, rows }: SlowMoversSectionProps) {
  return (
    <section className="stack stack--wide" aria-labelledby="slow-title">
      <h2 id="slow-title" className="visually-hidden">
        Lento movimiento
      </h2>
      <dl className="figures">
        <div>
          <dt>Productos lentos</dt>
          <dd>{summary.slow_movers}</dd>
        </div>
        <div>
          <dt>Dinero parado</dt>
          <dd>{formatCents(summary.tied_up_cents)}</dd>
        </div>
        <div>
          <dt>Muy nuevos para juzgar</dt>
          <dd>{summary.excluded.too_new}</dd>
        </div>
        <div>
          <dt>Días de historia</dt>
          <dd>{summary.history_days}</dd>
        </div>
      </dl>
      {summary.without_cost > 0 && (
        <p className="notice" role="status">
          {summary.without_cost === 1 ? '1 de estos productos no tiene' : `${summary.without_cost} de estos productos no tienen`}{' '}
          costo: su dinero parado no se puede calcular y van al final.
        </p>
      )}
      {rows.length === 0 ? (
        <div className="panel stack" data-testid="no-slow-movers">
          <p className="panel__value">Todavía no hay productos lentos</p>
          <p className="panel__detail">
            Un producto cuenta como lento cuando lleva 60 días o más con existencia y sin venderse. Tu negocio tiene{' '}
            {summary.history_days} días de historia
            {summary.excluded.too_new > 0
              ? `, así que ${summary.excluded.too_new} productos que no se han vendido todavía son muy nuevos para juzgarlos.`
              : '.'}
          </p>
        </div>
      ) : (
        <ul className="analytics__slow-list">
          {rows.map((row) => (
            <li key={row.productId} className="panel stack stack--wide" data-testid="slow-row">
              <div className="analytics__card-head">
                <strong>{row.name}</strong>
                <span className={row.missingCost ? 'pill pill--warn' : 'pill pill--danger'}>{row.tiedUp}</span>
              </div>
              <p className="panel__detail">
                {row.reason} · Existencia: <span className="mono">{row.stock}</span>
              </p>
              {row.explanation && (
                <p className="analytics__explanation">
                  {row.explanation}
                  <span className="table__hint">{row.explanationByModel ? 'Redactado con IA' : 'Explicación automática'}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
