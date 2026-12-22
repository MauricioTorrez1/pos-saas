'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { EMPTY_AUTH_FORM, type AuthFormState } from '@/lib/auth-messages';
import { APP_ROLES, ROLE_LABELS } from '@/lib/identity';

interface InviteFormProps {
  /** Server Action that sends the invitation. */
  action: (previous: AuthFormState, data: FormData) => Promise<AuthFormState>;
  /** UUIDv7 rendered by the page, sent as `Idempotency-Key`; a double submit invites once. */
  idempotencyKey: string;
}

/**
 * The form to invite a person (AUTH-05). It keeps what was typed when the core refuses it, and clears it once the
 * invitation went out; the page then renders a new key for the next one.
 */
export function InviteForm({ action, idempotencyKey }: InviteFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_AUTH_FORM);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.severity === 'ok') {
      form.current?.reset();
    }
  }, [state]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form ref={form} className="form" onSubmit={submit} aria-busy={pending}>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} readOnly />
      <div className="field">
        <label htmlFor="invite-email">Correo</label>
        <input id="invite-email" name="email" type="email" autoComplete="off" required />
      </div>
      <div className="field">
        <label htmlFor="invite-name">Nombre</label>
        <input id="invite-name" name="displayName" type="text" autoComplete="off" maxLength={80} required />
      </div>
      <div className="field">
        <label htmlFor="invite-role">Rol</label>
        <select id="invite-role" name="role" defaultValue="cashier">
          {APP_ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
      </div>
      {state.message && (
        <p
          className={state.severity === 'ok' ? 'notice notice--ok' : 'notice notice--danger'}
          role={state.severity === 'ok' ? 'status' : 'alert'}
        >
          {state.message}
        </p>
      )}
      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Enviando…' : 'Mandar invitación'}
        </button>
      </div>
    </form>
  );
}
