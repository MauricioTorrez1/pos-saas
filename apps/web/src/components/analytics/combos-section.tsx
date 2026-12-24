import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatBasisPoints } from '@/lib/analytics/margin';
import type { ComboView, RawComboReport } from '@/lib/analytics/types';

interface CombosSectionProps {
  summary: RawComboReport['summary'];
  rows: ComboView[];
  /** The margin form, drawn above the combos. */
  marginForm: ReactNode;
}

function ComboCard({ combo }: { combo: ComboView }) {
  return (
    <li className="panel stack stack--wide" data-testid={combo.unknownCost ? 'combo-unknown-cost' : 'combo-row'}>
      <div className="analytics__card-head">
        <strong>
          {combo.first.name} + {combo.second.name}
        </strong>
        <span className={combo.unknownCost ? 'pill pill--warn' : 'pill'}>{combo.price} sin IVA</span>
      </div>
      <ul className="analytics__combo-facts">
        <li>{combo.together}</li>
        <li>{combo.confidence}</li>
        <li>{combo.lift}</li>
      </ul>
      {combo.unknownCost ? (
        <p className="panel__detail">
          Falta el costo de{' '}
          <Link href={`/catalog/${combo.first.productId}`}>{combo.first.name}</Link> o de{' '}
          <Link href={`/catalog/${combo.second.productId}`}>{combo.second.name}</Link>: sin él no se sabe si el combo
          respeta tu margen. Captúralo en la caja.
        </p>
      ) : (
        <dl className="figures figures--compact">
          <div>
            <dt>Precio actual sin IVA</dt>
            <dd>
              {combo.price}
              <span className="table__hint">
                {combo.first.price} + {combo.second.price}
              </span>
            </dd>
          </div>
          <div>
            <dt>Margen actual</dt>
            <dd>{combo.margin}</dd>
          </div>
          <div>
            <dt>Precio más bajo que respeta tu margen</dt>
            <dd>{combo.minPrice}</dd>
          </div>
          <div>
            <dt>Descuento máximo</dt>
            <dd>{combo.maxDiscount}</dd>
          </div>
        </dl>
      )}
    </li>
  );
}

/**
 * «Combos»: pairs of products the customers buy together, none below the owner's minimum margin (F5-04, F5-06,
 * ADR 0134). The analysis only proposes; turning a combo into a rule is F5-08.
 */
export function CombosSection({ summary, rows, marginForm }: CombosSectionProps) {
  const ready = rows.filter((row) => !row.unknownCost);
  const unknown = rows.filter((row) => row.unknownCost);
  const unknownCount = summary.flagged_unknown_cost + summary.left_out.unknown_cost;

  return (
    <section className="stack stack--wide" aria-labelledby="combos-title">
      <h2 id="combos-title" className="visually-hidden">
        Combos
      </h2>
      {marginForm}
      <dl className="figures">
        <div>
          <dt>Combos sugeridos</dt>
          <dd>{ready.length}</dd>
        </div>
        <div>
          <dt>Tickets analizados</dt>
          <dd>{summary.baskets}</dd>
        </div>
        <div>
          <dt>Fuera por margen</dt>
          <dd>{summary.left_out.below_minimum}</dd>
        </div>
        <div>
          <dt>Sin costo conocido</dt>
          <dd>{unknownCount}</dd>
        </div>
      </dl>
      <p className="panel__detail">
        Últimos {summary.window.days} días. Un par cuenta cuando aparece junto en {summary.thresholds.min_baskets_together}{' '}
        tickets o más y se compra junto al menos {summary.thresholds.min_lift} veces más que por casualidad. El margen se
        mide sobre el precio sin IVA con tu mínimo de {formatBasisPoints(summary.thresholds.min_margin_bp)}.
      </p>
      {summary.left_out.below_minimum > 0 && (
        <p className="notice" role="status" data-testid="combos-below-margin">
          {summary.left_out.below_minimum === 1 ? '1 par se vende junto' : `${summary.left_out.below_minimum} pares se venden juntos`}{' '}
          pero su margen ya está por debajo de tu mínimo, así que no se sugiere como combo.
        </p>
      )}
      {unknownCount > 0 && (
        <p className="notice" role="status" data-testid="combos-unknown-cost">
          {unknownCount === 1 ? '1 combo no se puede sugerir' : `${unknownCount} combos no se pueden sugerir`} todavía
          porque a uno de sus productos le falta el costo. Captúralo en la caja (Inventario → «Productos sin costo»,{' '}
          <kbd>Mayús F1</kbd>) y aparecerán aquí con su margen.{' '}
          {unknown.length > 0 && <a href="#combos-unknown">Ver cuáles son</a>}
        </p>
      )}
      {ready.length === 0 ? (
        <div className="panel stack" data-testid="no-combos">
          <p className="panel__value">Todavía no hay combos que sugerir</p>
          <p className="panel__detail">
            {summary.multi_product_baskets === 0
              ? 'Ningún ticket de la ventana tiene dos productos o más.'
              : `${summary.multi_product_baskets} de ${summary.baskets} tickets llevan dos productos o más; ningún par se repite lo suficiente o respeta tu margen todavía.`}
          </p>
        </div>
      ) : (
        <ul className="analytics__slow-list">
          {ready.map((combo) => (
            <ComboCard key={combo.key} combo={combo} />
          ))}
        </ul>
      )}
      {unknown.length > 0 && (
        <details className="panel" id="combos-unknown">
          <summary>Ver los combos sin costo ({unknown.length})</summary>
          <ul className="analytics__slow-list">
            {unknown.map((combo) => (
              <ComboCard key={combo.key} combo={combo} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
