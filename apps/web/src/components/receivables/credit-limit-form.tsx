'use client';

import { useActionState } from 'react';

interface CreditLimitFormProps {
  action: (previous: { error: string | null }, data: FormData) => Promise<{ error: string | null }>;
  /** The limit now, in pesos as the field shows it. */
  current: string;
}

/** The owner sets what a customer may owe on credit (F2-09). Zero takes the credit away. */
export function CreditLimitForm({ action, current }: CreditLimitFormProps) {
  const [state, submit, pending] = useActionState(action, { error: null });
  return (
    <form action={submit} className="stack">
      <div className="field">
        <label htmlFor="creditLimit">Límite de crédito (pesos)</label>
        <input id="creditLimit" name="creditLimit" inputMode="decimal" defaultValue={current} required maxLength={14} autoComplete="off" />
      </div>
      {state.error && (
        <p className="field__error" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="button" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar límite'}
      </button>
    </form>
  );
}
