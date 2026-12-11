import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { captureDayLabel } from '../../shared/capture-day';
import type { SaleSummary, ToolsApi } from '../../shared/register-tools';
import { MOVE_REASON_MAX_LENGTH, type MoveOptionsResult, type MoveSaleDayResult } from '../../shared/sale-day-move';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';

type Options = Extract<MoveOptionsResult, { status: 'ok' }>;

interface MoveSaleDayPanelProps {
  readonly toolsApi: ToolsApi;
  readonly sale: SaleSummary;
  readonly isOwner: boolean;
  /** Called with the sentence to show once the sale moved. */
  readonly onMoved: (done: string) => void;
  readonly onBack: () => void;
}

function describeRefusal(result: Exclude<MoveSaleDayResult, { status: 'moved' }>): string {
  switch (result.status) {
    case 'not_found':
      return 'No encontramos esa venta. Cierra la lista y vuelve a abrirla.';
    case 'has_returns':
      return 'Esta venta tiene una devolución y se queda en su día: su reembolso ya se contó ahí.';
    case 'day_not_allowed':
      return 'Ese día ya no se puede elegir. Vuelve a abrir la venta para ver los días permitidos.';
    case 'authorization_required':
      return 'Mover una venta de día lo aprueba el dueño. Escribe su PIN.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${String(result.attemptsLeft)} intentos.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos.';
  }
}

function dayOption(day: string, isCut: boolean): string {
  return isCut ? `${captureDayLabel(day)} · ya tiene corte` : captureDayLabel(day);
}

/**
 * Explains what a move changes, before it is confirmed (ADR 0107): the day the sale leaves loses its total, the day it goes
 * to gains it, and the money stays in the cut where it was charged.
 *
 * @param options the day the sale counts on now and its total
 * @param toDay the day chosen
 * @param isTargetCut whether the chosen day already has its cut
 * @returns the sentences to show
 */
export function moveImpact(options: Options, toDay: string, isTargetCut: boolean): string[] {
  const total = formatCents(options.totalCents);
  const sentences = [
    `El ${captureDayLabel(options.currentDay)} baja ${total} en ventas y el ${captureDayLabel(toDay)} sube ${total} en «Resumen» (F11), «Ventas del día» y el estado de resultados.`,
    'El dinero se queda en el corte donde se cobró: ningún efectivo esperado ni ningún corte cambia.',
  ];
  if (options.currentDayIsCut || isTargetCut) {
    sentences.push('Uno de los dos días ya tiene su corte. El corte no se modifica; solo cambian los reportes del día.');
  }
  return sentences;
}

/**
 * Moves a charged sale to another business day (E1-74), for a sale rung up on the wrong day: it shows the days allowed,
 * which of them already have their cut, and what changes; it asks for a reason, and a cashier needs the PIN of the owner.
 *
 * @param props.toolsApi bridge for the move
 * @param props.sale the sale chosen in the list
 * @param props.isOwner whether the owner is signed in
 * @param props.onMoved called once the sale moved
 * @param props.onBack called to go back to the list
 * @returns the panel
 */
export function MoveSaleDayPanel({ toolsApi, sale, isOwner, onMoved, onBack }: MoveSaleDayPanelProps): ReactElement {
  const [options, setOptions] = useState<MoveOptionsResult | null>(null);
  const [toDay, setToDay] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => {
    toolsApi.saleDayMoveOptions(sale.saleId).then(
      (result) => {
        setOptions(result);
        if (result.status === 'ok' && result.days.length > 0) {
          setToDay(result.days[0]!.day);
        }
      },
      () => setMessage('No se pudieron leer los días. Intenta de nuevo.'),
    );
  }, [toolsApi, sale.saleId, setMessage]);

  const confirm = (): void => {
    if (reason.trim() === '') {
      setMessage('Escribe por qué se mueve la venta. Queda en la bitácora.');
      return;
    }
    run(async () => {
      const result = await toolsApi.moveSaleDay({ saleId: sale.saleId, toDay, reason: reason.trim(), ...(isOwner || pin === '' ? {} : { ownerPin: pin }) });
      if (result.status !== 'moved') {
        setMessage(describeRefusal(result));
        return;
      }
      onMoved(`Venta ${result.folio} movida del ${captureDayLabel(result.fromDay)} al ${captureDayLabel(result.toDay)}. Su dinero sigue en el corte donde se cobró.`);
    });
  };

  const ready = options?.status === 'ok' ? options : null;
  const target = ready?.days.find((day) => day.day === toDay);

  return (
    <>
      <p className="quantity-price">
        Venta <strong>{sale.folio}</strong> · {formatCents(sale.totalCents)}
        {ready !== null && <> · cuenta en el {captureDayLabel(ready.currentDay)}</>}
      </p>
      {options?.status === 'has_returns' && <p className="notice">Esta venta tiene una devolución y se queda en su día: su reembolso ya se contó ahí.</p>}
      {options?.status === 'not_found' && <p className="notice">No encontramos esa venta. Cierra la lista y vuelve a abrirla.</p>}
      {ready !== null && ready.days.length === 0 && <p className="notice">No hay otro día permitido para esta venta.</p>}
      {ready !== null && target !== undefined && (
        <>
          <SelectField label="Mover al día" value={toDay} onChange={setToDay} options={ready.days.map((day) => ({ value: day.day, label: dayOption(day.day, day.isCut) }))} />
          {moveImpact(ready, toDay, target.isCut).map((sentence) => (
            <p key={sentence} className="notice">
              {sentence}
            </p>
          ))}
          <Field label="Motivo" value={reason} onChange={setReason} autoFocus maxLength={MOVE_REASON_MAX_LENGTH} hint="Por ejemplo: se capturó en el día anterior por error." />
          {!isOwner && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} onEnter={confirm} />}
        </>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        {target !== undefined && (
          <button type="button" className="button button-primary" disabled={isBusy} onClick={confirm}>
            Mover la venta {sale.folio}
          </button>
        )}
      </div>
    </>
  );
}
