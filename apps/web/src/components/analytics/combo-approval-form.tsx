'use client';

import { useActionState } from 'react';
import type { ApprovalState } from '@/app/analytics/combo-actions';

interface ComboApprovalFormProps {
  action: (previous: ApprovalState, data: FormData) => Promise<ApprovalState>;
  /** The UUIDv7 the page rendered: the id of the decision and of its rule. */
  id: string;
  /** The pair and the suggestion, carried as hidden fields. */
  hidden: Record<string, string>;
  /** The price to start from, in pesos. */
  price: string;
  validFrom: string;
  validUntil: string;
  /** The lowest price that keeps the margin, already as money, for the hint. */
  lowest: string;
}

/** The owner picks the combo price and its days; the core checks the margin again before saving (ADR 0146). */
export function ComboApprovalForm({ action, id, hidden, price, validFrom, validUntil, lowest }: ComboApprovalFormProps) {
  const [state, formAction, pending] = useActionState(action, { error: null });
  return (
    <form action={formAction} className="panel form" data-testid="combo-approval-form">
      <input type="hidden" name="id" value={id} />
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="form__row">
        <div className="field field--narrow">
          <label htmlFor="price">Precio del combo con IVA ($)</label>
          <input id="price" name="price" inputMode="decimal" defaultValue={price} aria-describedby="price-hint" required />
        </div>
        <p id="price-hint" className="field__hint">
          Lo que paga el cliente por los dos. Lo más bajo que respeta tu margen es {lowest}.
        </p>
      </div>
      <div className="form__row">
        <div className="field field--narrow">
          <label htmlFor="validFrom">Empieza</label>
          <input id="validFrom" name="validFrom" type="date" defaultValue={validFrom} required />
        </div>
        <div className="field field--narrow">
          <label htmlFor="validUntil">Termina (opcional)</label>
          <input id="validUntil" name="validUntil" type="date" defaultValue={validUntil} />
        </div>
      </div>
      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Guardando…' : 'Aprobar y crear la promoción'}
        </button>
      </div>
      {state.error && (
        <p className="notice notice--danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
