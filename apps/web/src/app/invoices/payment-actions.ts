'use server';

import { revalidatePath } from 'next/cache';
import { formatCents, parsePesosToCents, paymentFailureMessage } from '@/lib/invoicing/messages';
import { EMPTY_PAYMENT_STATE, PAYMENT_FORMS, type PaymentActionState } from '@/lib/invoicing/types';
import { getInvoicingApi } from '@/lib/server';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/u;
/** Codes after which nobody knows whether the complement was stamped: the retry must carry the same payment id. */
const UNKNOWN_OUTCOME_CODES = new Set(['outcome_unknown', 'in_progress']);

function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Registers a payment received against a PPD invoice and stamps its payment complement (ADR 0094). The form sends the
 * payment id it generated when it was drawn, so clicking again after a timeout never stamps a second complement.
 *
 * Fields: `invoiceId`, `paymentId` (UUIDv7), `amount` in pesos, `paymentForm` and, optionally, `paidOn` as
 * `yyyy-MM-dd` (noon of that day in Mexico City; empty means now).
 */
export async function registerPaymentAction(_previous: PaymentActionState, data: FormData): Promise<PaymentActionState> {
  const invoiceId = field(data, 'invoiceId');
  const paymentId = field(data, 'paymentId');
  if (!UUID_PATTERN.test(invoiceId) || !UUID_PATTERN.test(paymentId)) {
    return { ...EMPTY_PAYMENT_STATE, error: 'No reconocemos esa factura. Recarga la página.' };
  }
  const amountCents = parsePesosToCents(field(data, 'amount'));
  if (amountCents === null) {
    return { ...EMPTY_PAYMENT_STATE, error: 'Escribe el importe del pago en pesos, por ejemplo 1500.00.' };
  }
  const paymentForm = field(data, 'paymentForm');
  if (!(paymentForm in PAYMENT_FORMS)) {
    return { ...EMPTY_PAYMENT_STATE, error: 'Elige cómo se recibió el pago.' };
  }
  const paidOn = field(data, 'paidOn');
  if (paidOn !== '' && !LOCAL_DAY.test(paidOn)) {
    return { ...EMPTY_PAYMENT_STATE, error: 'Revisa la fecha del pago.' };
  }
  // Noon in Mexico City (UTC-6, no daylight saving since 2022) keeps the day the same in any time zone.
  const paidAt = paidOn === '' ? null : `${paidOn}T18:00:00Z`;

  const api = await getInvoicingApi();
  const paid = await api.registerPayment(invoiceId, { paymentId, amountCents, paymentForm, paidAt });
  revalidatePath('/invoices');
  if (!paid.ok) {
    const providerMessage = typeof paid.problem.providerMessage === 'string' ? paid.problem.providerMessage : null;
    const code = typeof paid.problem.code === 'string' ? paid.problem.code : '';
    const keepPaymentId = paid.status === 0 || UNKNOWN_OUTCOME_CODES.has(code);
    return { done: null, error: paymentFailureMessage(paid), providerMessage, keepPaymentId };
  }
  return {
    ...EMPTY_PAYMENT_STATE,
    done: `Pago ${paid.data.installment} por ${formatCents(paid.data.amountCents)} timbrado con UUID ${paid.data.fiscalUuid ?? '—'}.`,
  };
}
