'use client';

import { startTransition, useActionState, useState, type FormEvent } from 'react';
import { PRIVACY_NOTICE_TEXT } from '@/lib/customers/customer-form';
import { EMPTY_CUSTOMER_FORM, type Customer, type CustomerFormState } from '@/lib/customers/types';

interface CustomerFormProps {
  /** Server Action that saves the form. */
  action: (previous: CustomerFormState, data: FormData) => Promise<CustomerFormState>;
  /** The customer being edited; absent on creation. */
  customer?: Customer;
  /** UUIDv7 rendered by the page, sent as `Idempotency-Key` on creation. */
  idempotencyKey?: string;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? (
    <p id={id} className="field__error" role="alert">
      {message}
    </p>
  ) : null;
}

interface TextFieldProps {
  name: string;
  label: string;
  defaultValue: string;
  error: string | undefined;
  type?: string;
  autoComplete?: string;
}

function TextField({ name, label, defaultValue, error, type = 'text', autoComplete = 'off' }: TextFieldProps) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type={type}
        defaultValue={defaultValue}
        autoComplete={autoComplete}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${name}-error` : undefined}
      />
      <FieldError id={`${name}-error`} message={error} />
    </div>
  );
}

/**
 * The form to create or edit a customer (F2-04). On creation it shows the privacy notice and asks whether the customer
 * accepted it; the core keeps nothing without that. It submits with `startTransition` so a rejected field does not
 * clear what was typed.
 */
export function CustomerForm({ action, customer, idempotencyKey }: CustomerFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_CUSTOMER_FORM);
  const [withFiscal, setWithFiscal] = useState(customer?.fiscal != null);
  const errors = state.errors;
  const fiscal = customer?.fiscal;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="form" onSubmit={submit} noValidate aria-busy={pending}>
      {idempotencyKey && <input type="hidden" name="idempotencyKey" value={idempotencyKey} />}
      {customer && <input type="hidden" name="expectedRevision" value={customer.revision} />}
      {state.message && (
        <p className="notice notice--danger" role="alert">
          {state.message}
        </p>
      )}
      <TextField name="name" label="Nombre" defaultValue={customer?.name ?? ''} error={errors.name} />
      <div className="form__row">
        <TextField name="phone" label="Teléfono" type="tel" defaultValue={customer?.phone ?? ''} error={errors.phone} />
        <TextField name="email" label="Correo" type="email" defaultValue={customer?.email ?? ''} error={errors.email} />
      </div>
      <div className="field">
        <label htmlFor="notes">Notas</label>
        <textarea id="notes" name="notes" rows={2} defaultValue={customer?.notes ?? ''} aria-invalid={Boolean(errors.notes)} />
        <FieldError id="notes-error" message={errors.notes} />
      </div>
      <label className="check">
        <input type="checkbox" name="withFiscal" checked={withFiscal} onChange={(event) => setWithFiscal(event.target.checked)} />
        Guardar datos fiscales para facturarle
      </label>
      {withFiscal && (
        <fieldset className="field fieldset">
          <legend>Datos fiscales</legend>
          <div className="form__row">
            <TextField name="rfc" label="RFC" defaultValue={fiscal?.rfc ?? ''} error={errors['fiscal.rfc']} />
            <TextField name="postalCode" label="Código postal fiscal" defaultValue={fiscal?.postalCode ?? ''} error={errors['fiscal.postalCode']} />
          </div>
          <TextField name="legalName" label="Razón social" defaultValue={fiscal?.legalName ?? ''} error={errors['fiscal.legalName']} />
          <div className="form__row">
            <TextField name="taxRegime" label="Régimen fiscal (clave del SAT)" defaultValue={fiscal?.taxRegime ?? ''} error={errors['fiscal.taxRegime']} />
            <TextField name="cfdiUse" label="Uso del CFDI (clave del SAT)" defaultValue={fiscal?.cfdiUse ?? ''} error={errors['fiscal.cfdiUse']} />
          </div>
        </fieldset>
      )}
      {customer ? (
        <label className="check">
          <input type="checkbox" name="active" defaultChecked={customer.active} />
          Cliente activo
        </label>
      ) : (
        <fieldset className="field fieldset">
          <legend>Aviso de privacidad</legend>
          <p className="field__hint">{PRIVACY_NOTICE_TEXT}</p>
          <label className="check">
            <input type="checkbox" name="privacyAccepted" aria-invalid={Boolean(errors.privacyAccepted)} />
            El cliente aceptó el aviso de privacidad
          </label>
          <FieldError id="privacyAccepted-error" message={errors.privacyAccepted} />
        </fieldset>
      )}
      <div>
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar cliente'}
        </button>
      </div>
    </form>
  );
}
