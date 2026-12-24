import { formatCents, lineAmountCents } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import { DEFAULT_WARRANTY_DAYS, MAX_WARRANTY_DAYS, partTotals, type DeliverRepairResult, type RepairOrder, type RepairPart, type RepairsApi } from '../../shared/repairs';
import { readTypedCents } from '../checkout/amount-input';
import { Field, Message, useAction } from '../ui/form-parts';

interface RepairDeliveryFormProps {
  readonly order: RepairOrder;
  readonly repairsApi: Pick<RepairsApi, 'deliver' | 'print'>;
  readonly onDelivered: (order: RepairOrder, printed: boolean) => void;
  readonly onCancel: () => void;
}

/**
 * Hands a ready device over (F2-23, ADR 0135): the total starts at the quote, or at the parts when there is none; the
 * deposit is taken off and the rest is charged in cash, with the change worked out from what the customer pays with; the
 * warranty starts at {@link DEFAULT_WARRANTY_DAYS} days. On delivery the receipt of the delivery is printed.
 *
 * @param props.order the order, ready
 * @param props.repairsApi the bridge of the repairs
 * @param props.onDelivered receives the delivered order and whether its receipt was printed
 * @param props.onCancel closes the form without delivering
 * @returns the form
 */
export function RepairDeliveryForm({ order, repairsApi, onDelivered, onCancel }: RepairDeliveryFormProps): ReactElement {
  const [total, setTotal] = useState(() => centsText(order.estimateCents ?? partsValueCents(order.parts)));
  const [paysWith, setPaysWith] = useState('');
  const [warranty, setWarranty] = useState(String(DEFAULT_WARRANTY_DAYS));
  const [note, setNote] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const totalCents = readTypedCents(total);
  const balanceCents = totalCents === null ? null : totalCents - order.depositCents;
  const paysWithCents = paysWith.trim() === '' ? null : readTypedCents(paysWith);
  const changeCents = balanceCents !== null && balanceCents > 0 && paysWithCents !== null && paysWithCents >= balanceCents ? paysWithCents - balanceCents : null;

  const deliver = (): void =>
    run(async () => {
      if (totalCents === null || total.trim() === '') {
        setMessage('Escribe cuánto cuesta la reparación, por ejemplo 520 o 520.50.');
        return;
      }
      const warrantyDays = /^\d{1,3}$/u.test(warranty.trim()) ? Number(warranty.trim()) : null;
      if (warrantyDays === null || warrantyDays > MAX_WARRANTY_DAYS) {
        setMessage(`Escribe los días de garantía, de 0 a ${String(MAX_WARRANTY_DAYS)}.`);
        return;
      }
      if (balanceCents !== null && balanceCents > 0 && paysWithCents !== null && paysWithCents < balanceCents) {
        setMessage(`Con ${formatCents(paysWithCents)} no alcanza para cobrar ${formatCents(balanceCents)}.`);
        return;
      }
      const result = await repairsApi.deliver({ orderId: order.id, totalCents, warrantyDays, note: note.trim() === '' ? null : note });
      const problem = deliveryProblem(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      if (result.status === 'delivered') {
        const printed = await repairsApi.print(result.order.id).then(
          (outcome) => outcome.status === 'printed',
          () => false,
        );
        onDelivered(result.order, printed);
      }
    });

  return (
    <section className="repair-delivery" aria-label="Entregar al cliente">
      <div className="form-grid">
        <Field label="Total de la reparación" value={total} onChange={setTotal} numeric="decimal" autoFocus maxLength={12} hint={order.estimateCents === null ? 'Sin presupuesto: empieza en el precio de las refacciones' : 'Empieza en el presupuesto'} />
        <Field label="Paga con (efectivo)" value={paysWith} onChange={setPaysWith} numeric="decimal" maxLength={12} hint="Opcional, para calcular el cambio" />
        <Field label="Garantía (días)" value={warranty} onChange={setWarranty} numeric="integer" maxLength={3} hint="0 para entregar sin garantía" />
        <Field label="Nota (opcional)" value={note} onChange={setNote} maxLength={500} onEnter={deliver} />
      </div>
      <dl className="repair-facts" aria-label="Cobro de la entrega">
        <dt>Anticipo</dt>
        <dd>−{formatCents(order.depositCents)}</dd>
        <dt>A cobrar en efectivo</dt>
        <dd aria-label="A cobrar en efectivo">{balanceCents === null ? '—' : balanceCents < 0 ? 'El total es menor que el anticipo' : formatCents(balanceCents)}</dd>
        {changeCents !== null && (
          <>
            <dt>Cambio</dt>
            <dd aria-label="Cambio">{formatCents(changeCents)}</dd>
          </>
        )}
      </dl>
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" disabled={isBusy} onClick={onCancel}>
          No entregar
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={deliver}>
          Cobrar y entregar
        </button>
      </div>
    </section>
  );
}

/**
 * What the parts of an order would cost at their sale price: where the total starts when there is no quote.
 *
 * @param parts the parts of the order
 * @returns cents, rounded per product as a sale line would be
 */
export function partsValueCents(parts: readonly RepairPart[]): number {
  return partTotals(parts).reduce((sum, total) => sum + lineAmountCents(total.unitPriceE4, { milli: total.quantityMilli, unit: total.unit }), 0);
}

/** Writes cents as the screen expects them typed: «520» or «520.50». */
function centsText(cents: number): string {
  const pesos = Math.trunc(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(pesos) : `${String(pesos)}.${String(rest).padStart(2, '0')}`;
}

/** @returns the message of a delivery that did not happen, or null when it did */
function deliveryProblem(result: DeliverRepairResult): string | null {
  switch (result.status) {
    case 'delivered':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Esa orden ya no existe.';
    case 'cash_closed':
      return 'Abre la caja para cobrar la reparación.';
  }
}
