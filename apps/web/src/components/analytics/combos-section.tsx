import Link from 'next/link';
import type { ReactNode } from 'react';
import { DISMISS_DAYS, pairKey, suggestionQuery, type PairState } from '@/lib/analytics/combo-decisions';
import { formatBasisPoints } from '@/lib/analytics/margin';
import type { ComboView, RawComboReport } from '@/lib/analytics/types';
import { uuidv7 } from '@/lib/uuid7';

interface CombosSectionProps {
  summary: RawComboReport['summary'];
  rows: ComboView[];
  /** The margin form, drawn above the combos. */
  marginForm: ReactNode;
  /** What the owner already decided about each pair, by `pairKey` (F5-08). */
  states: ReadonlyMap<string, PairState>;
  /** Dismisses a combo for some days. */
  dismissAction: (data: FormData) => Promise<void>;
  /** The outcome of the last approval or dismissal, from the query. */
  notice: 'approved' | 'dismissed' | 'dismiss_failed' | null;
}

const NOTICES = {
  approved: 'Listo: el combo ya es una promoción. Las cajas lo cobran en cuanto reciben los cambios.',
  dismissed: 'Listo: ese combo no volverá a aparecer durante el tiempo que elegiste.',
  dismiss_failed: 'No se pudo descartar el combo. Intenta de nuevo en un momento.',
} as const;

/** The approve link and the dismiss form of a combo the owner has not decided on yet (F5-08, ADR 0146). */
function ComboDecisionControls({
  combo,
  suggestedOn,
  dismissAction,
}: {
  combo: ComboView;
  suggestedOn: string;
  dismissAction: (data: FormData) => Promise<void>;
}) {
  const productIds: [string, string] = [combo.first.productId, combo.second.productId];
  const suggestion = { suggestedOn, ...combo.measured };
  return (
    <div className="form__actions" data-testid="combo-decision">
      <Link className="button" href={`/analytics/combos/approve?${suggestionQuery(productIds, suggestion)}`}>
        Aprobar como promoción
      </Link>
      <form action={dismissAction} className="form__row">
        <input type="hidden" name="id" value={uuidv7()} />
        <input type="hidden" name="a" value={productIds[0]} />
        <input type="hidden" name="b" value={productIds[1]} />
        <input type="hidden" name="on" value={suggestedOn} />
        <input type="hidden" name="lift" value={String(combo.measured.lift)} />
        <input type="hidden" name="attach" value={String(combo.measured.attachRate)} />
        <input type="hidden" name="baskets" value={String(combo.measured.basketsTogether)} />
        <label className="visually-hidden" htmlFor={`dismiss-${combo.key}`}>
          Ocultar durante
        </label>
        <select id={`dismiss-${combo.key}`} name="days" defaultValue="90">
          {DISMISS_DAYS.map((days) => (
            <option key={days} value={days}>
              {days} días
            </option>
          ))}
        </select>
        <button type="submit" className="button button--quiet">
          Descartar
        </button>
      </form>
    </div>
  );
}

function ComboCard({ combo, controls }: { combo: ComboView; controls?: ReactNode }) {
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
      {controls}
    </li>
  );
}

/**
 * «Combos»: pairs of products the customers buy together, none below the owner's minimum margin (F5-04, F5-06,
 * ADR 0134). The analysis only proposes; the owner approves a combo as a promotion or dismisses it (F5-08, ADR 0146).
 */
export function CombosSection({ summary, rows, marginForm, states, dismissAction, notice }: CombosSectionProps) {
  const stateOf = (row: ComboView) => states.get(pairKey(row.first.productId, row.second.productId));
  const hidden = rows.filter((row) => stateOf(row)?.kind === 'dismissed').length;
  const ready = rows.filter((row) => !row.unknownCost && stateOf(row)?.kind !== 'dismissed');
  const unknown = rows.filter((row) => row.unknownCost);
  const unknownCount = summary.flagged_unknown_cost + summary.left_out.unknown_cost;

  return (
    <section className="stack stack--wide" aria-labelledby="combos-title">
      <h2 id="combos-title" className="visually-hidden">
        Combos
      </h2>
      {marginForm}
      {notice && (
        <p className={notice === 'dismiss_failed' ? 'notice notice--danger' : 'notice notice--ok'} role="status" data-testid="combo-notice">
          {NOTICES[notice]}
        </p>
      )}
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
          {ready.map((combo) => {
            const state = stateOf(combo);
            return (
              <ComboCard
                key={combo.key}
                combo={combo}
                controls={
                  state?.kind === 'approved' ? (
                    <p className="panel__detail" data-testid="combo-approved">
                      <span className="pill">Ya es promoción</span> Archívala en <Link href="/promotions">Promociones</Link> si
                      quieres cambiar su precio.
                    </p>
                  ) : (
                    <ComboDecisionControls combo={combo} suggestedOn={summary.window.end} dismissAction={dismissAction} />
                  )
                }
              />
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <p className="panel__detail" data-testid="combos-dismissed">
          {hidden === 1 ? '1 combo descartado está oculto' : `${hidden} combos descartados están ocultos`} hasta que pase el
          tiempo que elegiste.
        </p>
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
