'use client';

import { useActionState, useEffect, useState } from 'react';
import { cancellationLabel, formatCents, mayAskToCancel } from '@/lib/invoicing/messages';
import {
  EMPTY_PAYMENT_STATE,
  PAYMENT_FORMS,
  type CfdiActionState,
  type PaymentActionState,
  type PaymentView,
} from '@/lib/invoicing/types';
import { uuidv7 } from '@/lib/uuid7';
import { CancelForm } from './cfdi-forms';

type PaymentAction = (previous: PaymentActionState, data: FormData) => Promise<PaymentActionState>;
type CfdiAction = (previous: CfdiActionState, data: FormData) => Promise<CfdiActionState>;

/** Writes cents as plain pesos for an input, such as `1160.50`; the integer is split, never divided as a float. */
function plainPesos(cents: number): string {
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

interface PaymentFormProps {
  action: PaymentAction;
  invoiceId: string;
  folio: number;
  /** What is still owed, in cents; offered as the amount. */
  balanceCents: number;
}

/**
 * Registers a payment received against a PPD invoice and stamps its complement (ADR 0095). The payment id is drawn
 * in the browser and kept while the outcome is unknown, so clicking again never stamps a second complement; after any
 * other answer the next payment gets a new id.
 */
export function PaymentForm({ action, invoiceId, folio, balanceCents }: PaymentFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_PAYMENT_STATE);
  const [paymentId, setPaymentId] = useState<string | null>(null);

  // Drawn after mounting, so the server render and the browser agree, and redrawn after every settled answer.
  useEffect(() => {
    if (!state.keepPaymentId) {
      setPaymentId(uuidv7());
    }
  }, [state]);

  const amountId = `amount-${invoiceId}`;
  return (
    <details>
      <summary>Registrar pago</summary>
      <form action={formAction} className="form">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <input type="hidden" name="paymentId" value={paymentId ?? ''} />
        <div className="field">
          <label htmlFor={amountId}>Importe recibido (pesos)</label>
          <input
            id={amountId}
            name="amount"
            inputMode="decimal"
            defaultValue={plainPesos(balanceCents)}
            aria-describedby={`${amountId}-hint`}
          />
          <p id={`${amountId}-hint`} className="field__hint">
            Folio {folio}: se deben {formatCents(balanceCents)}. Un pago parcial deja el resto pendiente.
          </p>
        </div>
        <div className="field">
          <label htmlFor={`form-${invoiceId}`}>Forma de pago</label>
          <select id={`form-${invoiceId}`} name="paymentForm" defaultValue="03">
            {Object.entries(PAYMENT_FORMS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`paid-on-${invoiceId}`}>Fecha del pago (vacía: hoy)</label>
          <input id={`paid-on-${invoiceId}`} name="paidOn" type="date" />
        </div>
        <div className="form__actions">
          <button type="submit" className="button" disabled={pending || paymentId === null}>
            {pending ? 'Timbrando…' : 'Timbrar el complemento de pago'}
          </button>
        </div>
      </form>
      {state.error ? (
        <div className="notice notice--danger" role="alert">
          <p>{state.error}</p>
          {state.providerMessage && <p>Facturapi dice: «{state.providerMessage}»</p>}
        </div>
      ) : (
        state.done && (
          <p className="notice notice--ok" role="status">
            {state.done}
          </p>
        )
      )}
    </details>
  );
}

interface PaymentListProps {
  payments: PaymentView[];
  /** Only the owner holds `invoice.cancel`; anyone else sees no cancel form. */
  mayCancel: boolean;
  cancelAction: CfdiAction;
}

const PAYMENT_STATUS_LABELS: Record<PaymentView['status'], string> = {
  stamped: 'Timbrado',
  pending: 'En proceso',
  failed: 'Rechazado',
};

/**
 * The latest payments of PPD invoices with their complements. Cancelling a complement (motive 02 or 03) makes its
 * amount owed again; the payment that replaces it takes its installment number.
 */
export function PaymentList({ payments, mayCancel, cancelAction }: PaymentListProps) {
  if (payments.length === 0) {
    return <p>Todavía no hay pagos de facturas a crédito.</p>;
  }
  return (
    <table className="table" aria-label="Pagos recibidos">
      <thead>
        <tr>
          <th scope="col">Folio</th>
          <th scope="col">Parcialidad</th>
          <th scope="col">Importe</th>
          <th scope="col">Saldo anterior</th>
          <th scope="col">Estado</th>
          <th scope="col">UUID</th>
          {mayCancel && <th scope="col">Acciones</th>}
        </tr>
      </thead>
      <tbody>
        {payments.map((payment) => {
          const stamped = payment.status === 'stamped';
          return (
            <tr key={payment.id}>
              <td>{payment.folio}</td>
              <td>{payment.installment}</td>
              <td>{formatCents(payment.amountCents)}</td>
              <td>{formatCents(payment.previousBalanceCents)}</td>
              <td>
                {PAYMENT_STATUS_LABELS[payment.status]}
                {stamped && ` · ${cancellationLabel(payment.cancellationStatus)}`}
                {payment.status === 'pending' && payment.errorCode && ' (Facturapi no respondió; vuelve a timbrarlo)'}
              </td>
              <td className="mono">{payment.fiscalUuid ?? '—'}</td>
              {mayCancel && (
                <td>
                  {(mayAskToCancel(stamped, payment.cancellationStatus) || payment.cancellationStatus === 'pending') && (
                    <CancelForm
                      action={cancelAction}
                      kind="payment"
                      id={payment.id}
                      status={payment.cancellationStatus}
                      defaultMotive="02"
                    />
                  )}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
