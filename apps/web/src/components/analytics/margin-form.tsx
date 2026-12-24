'use client';

import { useActionState } from 'react';
import { basisPointsToPercentText, formatBasisPoints } from '@/lib/analytics/margin';
import { EMPTY_MARGIN_STATE, type MarginActionState } from '@/lib/analytics/margin-state';

interface MarginFormProps {
  action: (previous: MarginActionState, data: FormData) => Promise<MarginActionState>;
  /** The minimum in force, in basis points. */
  basisPoints: number;
  /** `false` when the core did not answer and the default is shown. */
  stored: boolean;
}

/** The owner's minimum margin: no combo below it is ever suggested (ADR 0134, ADR 0136). */
export function MarginForm({ action, basisPoints, stored }: MarginFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_MARGIN_STATE);
  const current = state.saved ?? basisPoints;

  return (
    <form action={formAction} className="panel form" data-testid="margin-form">
      <div className="form__row">
        <div className="field field--narrow">
          <label htmlFor="minMargin">Margen mínimo (%)</label>
          <input
            key={current}
            id="minMargin"
            name="minMargin"
            inputMode="decimal"
            defaultValue={basisPointsToPercentText(current)}
            aria-describedby="min-margin-hint"
          />
        </div>
        <p id="min-margin-hint" className="field__hint">
          Lo que quieres ganar, como mínimo, sobre el precio sin IVA. Ningún combo que lo rompa aparece aquí.
          {!stored && ' No se pudo leer tu margen guardado; se usa el 15 %.'}
        </p>
      </div>
      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar margen'}
        </button>
      </div>
      {state.error && (
        <p className="notice notice--danger" role="alert">
          {state.error}
        </p>
      )}
      {state.saved !== null && !state.error && (
        <p className="notice notice--ok" role="status">
          Margen mínimo guardado: {formatBasisPoints(state.saved)}.
        </p>
      )}
    </form>
  );
}
