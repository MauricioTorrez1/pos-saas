'use client';

import { useActionState, useCallback, useRef } from 'react';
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
  // The id of the payment being stamped; null once an answer settles it, so the next submit draws a new one.
  const paymentIdRef = useRef<string | null>(null);
  // Drawn when the form is sent, not when it renders: the server render needs none, and the id an answer leaves is
  // decided before the button can be clicked again, so a quick second click never reuses or skips it.
  const submitWithPaymentId = useCallback(
    async (previous: PaymentActionState, data: FormData): Promise<PaymentActionState> => {
      const paymentId = paymentIdRef.current ?? uuidv7();
      paymentIdRef.current = paymentId;
      data.set('paymentId', paymentId);
      const result = await action(previous, data);
      paymentIdRef.current = result.keepPaymentId ? paymentId : null;
      return result;
    },
    [action],
  );
  const [state, formAction, pending] = useActionState(submitWithPaymentId, EMPTY_PAYMENT_STATE);

  const amountId = `amount-${invoiceId}`;
  return (
    <details>
      <summary>Registrar pago</summary>
      <form action={formAction} className="form">
        <input type="hidden" name="invoiceId" value={invoiceId} />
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
          <button type="submit" className="button" disabled={pending}>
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
