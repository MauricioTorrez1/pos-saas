'use client';

import { useActionState } from 'react';
import {
  EMPTY_SETTINGS_STATE,
  SALE_IN_GLOBAL_POLICIES,
  SALE_IN_GLOBAL_POLICY_LABELS,
  type SaleInGlobalPolicy,
  type SettingsActionState,
} from '@/lib/invoicing/types';

type SettingsAction = (previous: SettingsActionState, data: FormData) => Promise<SettingsActionState>;

interface InvoicingSettingsFormProps {
  /** The policy in force. */
  policy: SaleInGlobalPolicy;
  /** Only the owner may change it (`invoice.settings`); everyone else sees it read-only. */
  mayChange: boolean;
  action: SettingsAction;
}

/**
 * What the business does when a customer asks for the invoice of a sale already in a stamped global (ADR 0093). The
 * owner picks one of three options with the accountant; a manager sees which one is in force.
 */
export function InvoicingSettingsForm({ policy, mayChange, action }: InvoicingSettingsFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_SETTINGS_STATE);
  const current = state.saved ?? policy;

  if (!mayChange) {
    return (
      <p>
        <strong>{SALE_IN_GLOBAL_POLICY_LABELS[current].title}.</strong> {SALE_IN_GLOBAL_POLICY_LABELS[current].detail} Solo el
        dueño lo cambia.
      </p>
    );
  }

  return (
    <form action={formAction} className="form">
      <fieldset className="stack">
        <legend>Si un cliente pide factura de una venta que ya va en una factura global timbrada</legend>
        {SALE_IN_GLOBAL_POLICIES.map((option) => (
          <label key={option} className="choice">
            <input type="radio" name="saleInGlobalPolicy" value={option} defaultChecked={option === current} />
            <span>
              <strong>{SALE_IN_GLOBAL_POLICY_LABELS[option].title}</strong>
              <br />
              {SALE_IN_GLOBAL_POLICY_LABELS[option].detail}
            </span>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="button" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar ajuste'}
      </button>
      {state.error && (
        <p className="notice notice--danger" role="alert">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p className="notice notice--ok" role="status">
          Guardado: {SALE_IN_GLOBAL_POLICY_LABELS[state.saved].title}.
        </p>
      )}
    </form>
  );
}
