'use client';

import { startTransition, useActionState, type FormEvent } from 'react';
import { EMPTY_AUTH_FORM, type AuthFormState } from '@/lib/auth-messages';
import { ROLE_LABELS } from '@/lib/identity';
import { PERMISSION_MODULES } from '@/lib/roles/permission-catalog';
import { BASE_ROLES, MAX_ROLE_NAME_LENGTH, type RoleDraft } from '@/lib/roles/roles-api';

interface RoleFormProps {
  /** Server Action that saves the role. */
  action: (previous: AuthFormState, data: FormData) => Promise<AuthFormState>;
  /** What the form starts with: a copied template, an existing role, or nothing. */
  initial: RoleDraft;
  /** Ids the core says only an owner may hold; they are shown, but cannot be ticked. */
  ownerOnly: readonly string[];
  /** UUIDv7 of a new role, sent as its id; absent when editing. */
  id?: string;
  submitLabel: string;
}

/**
 * The form of a custom role (F4-07): its name, the role it is based on, and the checklist of permissions grouped by
 * module. Owner-only permissions are listed so the owner sees why they are missing, but they stay disabled.
 */
export function RoleForm({ action, initial, ownerOnly, id, submitLabel }: RoleFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_AUTH_FORM);
  const locked = new Set(ownerOnly);
  const granted = new Set(initial.permissions);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="form" onSubmit={submit} aria-busy={pending}>
      {id && <input type="hidden" name="id" value={id} readOnly />}
      <div className="field">
        <label htmlFor="role-name">Nombre del rol</label>
        <input
          id="role-name"
          name="name"
          type="text"
          autoComplete="off"
          maxLength={MAX_ROLE_NAME_LENGTH}
          defaultValue={initial.name}
          placeholder="Por ejemplo: Cajero de fin de semana"
          required
        />
      </div>
      <div className="field">
        <label htmlFor="role-base">Se basa en</label>
        <select id="role-base" name="baseRole" defaultValue={initial.baseRole}>
          {BASE_ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
        <p className="field__hint">
          La caja trata a la persona como este rol cuando no hay internet, y decide de quién puede cambiar el PIN.
        </p>
      </div>
      {PERMISSION_MODULES.map((module) => (
        <fieldset key={module.key} className="fieldset role-checklist">
          <legend>{module.label}</legend>
          {module.permissions.map((permission) => {
            const ownerOnlyPermission = locked.has(permission.id);
            const inputId = `permission-${permission.id}`;
            return (
              <div key={permission.id} className="check">
                <input
                  id={inputId}
                  type="checkbox"
                  name="permission"
                  value={permission.id}
                  defaultChecked={!ownerOnlyPermission && granted.has(permission.id)}
                  disabled={ownerOnlyPermission}
                />
                <label htmlFor={inputId}>
                  {permission.description}
                  {ownerOnlyPermission && <span className="badge--muted">Solo el dueño</span>}
                </label>
              </div>
            );
          })}
        </fieldset>
      ))}
      {state.message && (
        <p className="notice notice--danger" role="alert">
          {state.message}
        </p>
      )}
      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Guardando…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
