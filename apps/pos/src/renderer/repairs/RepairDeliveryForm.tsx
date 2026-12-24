import { formatCents, lineAmountCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { PaymentTender } from '../../shared/payment-plan';
import { DEFAULT_WARRANTY_DAYS, MAX_WARRANTY_DAYS, partTotals, type DeliverRepairResult, type RepairOrder, type RepairPart, type RepairsApi } from '../../shared/repairs';
import { readTypedCents } from '../checkout/amount-input';
import { PaymentForm } from '../checkout/PaymentForm';
import { Field, Message, useAction } from '../ui/form-parts';

/** What the screen says once a device was handed over. */
export interface DeliveryOutcome {
  readonly order: RepairOrder;
  readonly printed: boolean;
  readonly changeCents: number;
  readonly cardFolios: readonly string[];
}

interface RepairDeliveryFormProps {
  readonly order: RepairOrder;
  readonly repairsApi: Pick<RepairsApi, 'deliver' | 'print' | 'peekCardFolio'>;
  readonly onDelivered: (outcome: DeliveryOutcome) => void;
  readonly onCancel: () => void;
  /** Told whether the payment step is showing, so Esc goes back a step instead of closing the panel. */
  readonly onChargingChange?: (isCharging: boolean) => void;
}

/** The first step asks for the total and the warranty; the second charges the balance, when there is one. */
type Step = { readonly kind: 'details' } | { readonly kind: 'payment'; readonly totalCents: number; readonly warrantyDays: number; readonly note: string | null };

/**
 * Hands a ready device over (F2-23, ADR 0135) in two steps. First the total, which starts at the quote or at the parts
 * when there is none, the warranty, which starts at {@link DEFAULT_WARRANTY_DAYS} days, and a note. Then, when the deposit
 * does not cover the total, the balance is charged with the same payment form of a sale (F2-23b, ADR 0138): cash chosen
 * with the balance on it, E, T and S to choose cash, card or transfer, the change, and the local folio of the next card to
 * type in the terminal. A warranty claim is delivered without a charge (F2-25). On delivery the receipt is printed.
 *
 * @param props.order the order, ready
 * @param props.repairsApi the bridge of the repairs
 * @param props.onDelivered receives the delivered order, whether its receipt was printed, the change and the card folios
 * @param props.onCancel closes the form without delivering
 * @param props.onChargingChange told whether the payment step is showing
 * @returns the form
 */
export function RepairDeliveryForm({ order, repairsApi, onDelivered, onCancel, onChargingChange }: RepairDeliveryFormProps): ReactElement {
  const isClaim = order.warrantyOf !== null;
  const [total, setTotal] = useState(() => (isClaim ? '0' : centsText(order.estimateCents ?? partsValueCents(order.parts))));
  const [warranty, setWarranty] = useState(String(DEFAULT_WARRANTY_DAYS));
  const [note, setNote] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'details' });
  const [nextCardFolio, setNextCardFolio] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const totalCents = readTypedCents(total);
  const balanceCents = totalCents === null ? null : totalCents - order.depositCents;

  useEffect(() => {
    onChargingChange?.(step.kind === 'payment');
    return () => onChargingChange?.(false);
  }, [onChargingChange, step.kind]);

  useEffect(() => {
    if (step.kind !== 'payment') {
      return;
    }
    let isCurrent = true;
    repairsApi.peekCardFolio().then(
      (folio) => {
        if (isCurrent) {
          setNextCardFolio(folio);
        }
      },
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [repairsApi, step.kind]);

  const deliver = async (details: { readonly totalCents: number; readonly warrantyDays: number; readonly note: string | null }, payment?: PaymentTender): Promise<void> => {
    const result = await repairsApi.deliver({ orderId: order.id, ...details, ...(payment === undefined ? {} : { payment }) });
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
      onDelivered({ order: result.order, printed, changeCents: result.changeCents, cardFolios: result.cardFolios });
    }
  };

  const continueToCharge = (): void =>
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
      if (totalCents < order.depositCents) {
        setMessage(`El total no puede ser menor que el anticipo de ${formatCents(order.depositCents)}.`);
        return;
      }
      const details = { totalCents, warrantyDays, note: note.trim() === '' ? null : note };
      if (totalCents === order.depositCents) {
        await deliver(details);
        return;
      }
      setMessage(null);
      setStep({ kind: 'payment', ...details });
    });

  if (step.kind === 'payment') {
    const balance = step.totalCents - order.depositCents;
    return (
      <section className="repair-delivery" aria-label="Cobrar la reparación">
        <p className="dialog-hint">
          Cobro de {order.folio}: total {formatCents(step.totalCents)}, anticipo −{formatCents(order.depositCents)}, saldo <strong>{formatCents(balance)}</strong>
        </p>
        <PaymentForm
          totalCents={balance}
          isBusy={isBusy}
          submitLabel="Cobrar y entregar"
          backLabel="Regresar"
          nextCardFolio={nextCardFolio}
          onBack={() => {
            setMessage(null);
            setStep({ kind: 'details' });
          }}
          onSubmit={(payment) => run(() => deliver(step, payment))}
        />
        <Message text={message} />
      </section>
    );
  }

  return (
    <section className="repair-delivery" aria-label="Entregar al cliente">
      <div className="form-grid">
        <Field
          label="Total de la reparación"
          value={total}
          onChange={setTotal}
          numeric="decimal"
          autoFocus={!isClaim}
          readOnly={isClaim}
          maxLength={12}
          hint={isClaim ? `Garantía de ${order.warrantyOf!.folio}: sin cobro` : order.estimateCents === null ? 'Sin presupuesto: empieza en el precio de las refacciones' : 'Empieza en el presupuesto'}
        />
        <Field label="Garantía (días)" value={warranty} onChange={setWarranty} numeric="integer" autoFocus={isClaim} maxLength={3} hint="0 para entregar sin garantía" />
        <Field label="Nota (opcional)" value={note} onChange={setNote} maxLength={500} onEnter={continueToCharge} />
      </div>
      <dl className="repair-facts" aria-label="Cobro de la entrega">
        <dt>Anticipo</dt>
        <dd>−{formatCents(order.depositCents)}</dd>
        <dt>Saldo a cobrar</dt>
        <dd aria-label="Saldo a cobrar">{balanceCents === null ? '—' : balanceCents < 0 ? 'El total es menor que el anticipo' : formatCents(balanceCents)}</dd>
      </dl>
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" disabled={isBusy} onClick={onCancel}>
          No entregar
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={continueToCharge}>
          {balanceCents !== null && balanceCents > 0 ? 'Continuar al cobro' : 'Entregar sin cobro'}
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
