'use client';

import { useActionState } from 'react';
import type { RegisterCodeState } from '@/app/branches/actions';

interface RegisterCodeFormProps {
  action: (previous: RegisterCodeState, data: FormData) => Promise<RegisterCodeState>;
  branchId: string;
  branchCode: string;
}

/**
 * Asks for the code and name of a new register of a branch and shows the one-time key to type in it (ADR 0043,
 * ADR 0151). The key is shown once and is not kept by the panel.
 */
export function RegisterCodeForm({ action, branchId, branchCode }: RegisterCodeFormProps) {
  const [state, formAction, pending] = useActionState(action, { code: null, expiresAt: null, error: null });
  return (
    <form action={formAction} className="form form--inline" aria-label={`Nueva caja en ${branchCode}`}>
      <input type="hidden" name="branchId" value={branchId} />
      <label className="field">
        <span>Clave de la caja nueva en {branchCode}</span>
        <input name="registerCode" maxLength={10} pattern="[A-Za-z0-9]{1,10}" required />
      </label>
      <label className="field">
        <span>Nombre de la caja nueva en {branchCode}</span>
        <input name="registerName" maxLength={80} required />
      </label>
      <button type="submit" className="button button--quiet" disabled={pending}>
        {pending ? 'Generando…' : 'Generar código de alta'}
      </button>
      {state.code && (
        <p className="notice notice--ok" role="status">
          Escribe este código en la caja nueva: <strong className="mono">{state.code}</strong>. Solo se muestra ahora y vence el{' '}
          {new Date(state.expiresAt ?? '').toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })}.
        </p>
      )}
      {state.error && (
        <p className="notice notice--danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
