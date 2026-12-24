import { useState, type ReactElement } from 'react';

import type { UserSummary } from '../../shared/auth';
import { localDay } from '../../shared/quotes';
import { warrantyState, type ClaimWarrantyResult, type RepairOrder, type RepairsApi } from '../../shared/repairs';
import { Field, Message, useAction } from '../ui/form-parts';
import { formatWarrantyDay } from './warranty-day';

interface RepairWarrantyClaimProps {
  readonly order: RepairOrder;
  readonly user: UserSummary;
  readonly repairsApi: Pick<RepairsApi, 'claimWarranty' | 'print'>;
  readonly onClaimed: (claim: RepairOrder, printed: boolean) => void;
  readonly onCancel: () => void;
}

/**
 * Opens a warranty claim of a delivered order (F2-25, ADR 0138): what fails now and how the device comes back. While the
 * warranty is in force it opens at once; once it ran out, or when there was none, it says so with its last day, and an
 * owner opens it anyway (a cashier types the PIN of an owner). The receipt of the new order is printed.
 *
 * @param props.order the delivered order
 * @param props.user who is signed in, to know when the PIN of an owner is needed
 * @param props.repairsApi the bridge of the repairs
 * @param props.onClaimed receives the new order and whether its receipt was printed
 * @param props.onCancel closes the form
 * @returns the form
 */
export function RepairWarrantyClaim({ order, user, repairsApi, onClaimed, onCancel }: RepairWarrantyClaimProps): ReactElement {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [fault, setFault] = useState('');
  const [condition, setCondition] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();
  const isInForce = warrantyState(order.delivery, localDay(new Date())) === 'active';
  const needsOwnerPin = !isInForce && user.role !== 'owner';

  const claim = (): void =>
    run(async () => {
      const result = await repairsApi.claimWarranty({
        idempotencyKey,
        originalOrderId: order.id,
        reportedFault: fault,
        condition: condition.trim() === '' ? null : condition,
        override: !isInForce,
        ...(needsOwnerPin ? { ownerPin: pin } : {}),
      });
      const problem = claimProblem(result, order.folio);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      if (result.status === 'created') {
        const printed = await repairsApi.print(result.order.id).then(
          (outcome) => outcome.status === 'printed',
          () => false,
        );
        onClaimed(result.order, printed);
      }
    });

  return (
    <section className="quote-cancel" aria-label="Reclamar garantía">
      <p className="dialog-hint" role="status" aria-label="Estado de la garantía">
        {isInForce
          ? `Garantía vigente hasta el ${formatWarrantyDay(order.delivery!.warrantyUntil!)}: la reparación no se cobra.`
          : `${expiredText(order.folio, order.delivery?.warrantyUntil ?? null)} Solo el dueño puede abrirla de todos modos.`}
      </p>
      <Field label="Falla que reporta ahora" value={fault} onChange={setFault} autoFocus maxLength={500} />
      <Field label="Llega con (opcional)" value={condition} onChange={setCondition} maxLength={500} {...(needsOwnerPin ? {} : { onEnter: claim })} />
      {needsOwnerPin && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={12} onEnter={claim} />}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" disabled={isBusy} onClick={onCancel}>
          No reclamar
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={claim}>
          {isInForce ? 'Abrir reclamo de garantía' : 'Abrir con autorización del dueño'}
        </button>
      </div>
    </section>
  );
}

/** @returns «La garantía de TLAP-RC1-00001 venció el 23 ene 2027.» or that it had none */
function expiredText(folio: string, warrantyUntil: string | null): string {
  return warrantyUntil === null ? `${folio} se entregó sin garantía.` : `La garantía de ${folio} venció el ${formatWarrantyDay(warrantyUntil)}.`;
}

/** @returns the message of a claim that was not opened, or null when it was */
function claimProblem(result: ClaimWarrantyResult, folio: string): string | null {
  switch (result.status) {
    case 'created':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Esa orden ya no existe.';
    case 'expired':
      return `${expiredText(folio, result.warrantyUntil)} Solo el dueño puede abrirla de todos modos.`;
    case 'authorization_required':
      return 'Escribe el PIN del dueño para abrir una garantía vencida.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${String(result.attemptsLeft)} intentos.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos.';
  }
}
