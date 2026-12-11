import { useEffect, useState, type ReactElement } from 'react';

import {
  WEEKDAY_LABELS,
  WEEKDAYS,
  type OrderReviewApi,
  type OrderReviewSchedule,
  type ReviewAudience,
  type ReviewMoment,
  type Weekday,
} from '../../shared/order-review';
import type { Supplier } from '../../shared/supplier-order';
import { CheckField, Field, Message, SelectField, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal } from './order-form';

const AUDIENCE_OPTIONS: readonly { value: ReviewAudience; label: string }[] = [
  { value: 'owner', label: 'Solo al dueño' },
  { value: 'everyone', label: 'A quien entre (dueño o cajero)' },
];

const MOMENT_OPTIONS: readonly { value: ReviewMoment; label: string }[] = [
  { value: 'cash_open', label: 'Al abrir la caja' },
  { value: 'sign_in', label: 'Al entrar con el PIN' },
];

/**
 * Turns a day on or off in a list of days.
 *
 * @param days the days chosen
 * @param day the day ticked or unticked
 * @param isOn whether it is now ticked
 * @returns the new list, in order
 */
export function toggleDay(days: readonly Weekday[], day: Weekday, isOn: boolean): Weekday[] {
  const kept = days.filter((each) => each !== day);
  return (isOn ? [...kept, day] : kept).sort((left, right) => left - right);
}

/**
 * Says the schedule in one sentence, so the owner reads what they chose.
 *
 * @param schedule the schedule
 * @param suppliers the suppliers, for their names
 * @returns such as «Se pregunta los lunes y jueves al dueño, al abrir la caja.»
 */
export function describeSchedule(schedule: OrderReviewSchedule, suppliers: readonly Supplier[]): string {
  const days = (list: readonly Weekday[]): string => list.map((day) => WEEKDAY_LABELS[day].toLowerCase()).join(', ');
  const parts: string[] = [];
  if (schedule.weekdays.length > 0) {
    parts.push(`todo lo que falta los ${days(schedule.weekdays)}`);
  }
  for (const entry of schedule.supplierDays) {
    const name = suppliers.find((supplier) => supplier.id === entry.supplierId)?.name ?? 'un proveedor';
    parts.push(`lo de ${name} los ${days(entry.weekdays)}`);
  }
  if (parts.length === 0) {
    return 'No hay días elegidos: la caja no pregunta sola. Puedes revisar cuando quieras con «Revisar ahora».';
  }
  const who = schedule.audience === 'owner' ? 'al dueño' : 'a quien entre';
  const when = schedule.moment === 'cash_open' ? 'al abrir la caja' : 'al entrar';
  return `Se pregunta ${who}, ${when}: ${parts.join('; ')}.`;
}

interface OrderReviewSettingsProps {
  readonly api: OrderReviewApi;
  readonly suppliers: readonly Supplier[];
  /** The owner needs no PIN; a cashier types the one of an owner to save. */
  readonly isOwner: boolean;
  /** Opens the review now, whatever the day. */
  readonly onStartReview?: () => void;
  readonly onBack: () => void;
}

/**
 * The settings of the order-day review (E1-70, ADR 0104): which weekdays the register asks to review what is low, which days
 * belong to a single supplier, whom it asks, and when. It never interrupts a sale: it shows a notice the person opens.
 *
 * @param props.api bridge of the review
 * @param props.suppliers the active suppliers
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onStartReview opens the review now
 * @param props.onBack goes back to the orders
 * @returns the screen, to put inside a dialog
 */
export function OrderReviewSettings({ api, suppliers, isOwner, onStartReview, onBack }: OrderReviewSettingsProps): ReactElement {
  const [schedule, setSchedule] = useState<OrderReviewSchedule | null>(null);
  const [pin, setPin] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(
    () =>
      run(async () => {
        setSchedule((await api.orderReviewStatus()).schedule);
      }),
    [],
  );

  const change = (next: OrderReviewSchedule): void => {
    setSchedule(next);
    setNote(null);
    setMessage(null);
  };

  const supplierDaysOf = (supplierId: string): readonly Weekday[] => schedule?.supplierDays.find((entry) => entry.supplierId === supplierId)?.weekdays ?? [];

  const toggleSupplierDay = (supplierId: string, day: Weekday, isOn: boolean): void => {
    if (schedule === null) {
      return;
    }
    const others = schedule.supplierDays.filter((entry) => entry.supplierId !== supplierId);
    const weekdays = toggleDay(supplierDaysOf(supplierId), day, isOn);
    change({ ...schedule, supplierDays: weekdays.length === 0 ? others : [...others, { supplierId, weekdays }] });
  };

  const save = (): void => {
    if (schedule === null) {
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.saveOrderReviewSchedule({ schedule, ...(isOwner ? {} : { ownerPin: pin }) });
      if (result.status === 'saved' || result.status === 'unchanged') {
        setSchedule(result.schedule);
        setNote(result.status === 'saved' ? 'Listo. Los días de pedido quedaron guardados.' : 'No hay cambios que guardar.');
      } else {
        setPin('');
        setMessage(describeRefusal(result));
      }
    });
  };

  useWindowKeys({ F2: save, F5: onStartReview, Escape: onBack }, isBusy);

  return (
    <>
      <h2 id="order-title">Día de pedido</h2>
      {schedule === null ? (
        <p aria-busy="true">Cargando…</p>
      ) : (
        <>
          <p className="hint">{describeSchedule(schedule, suppliers)}</p>
          <fieldset className="weekday-picker">
            <legend>Días para revisar todo lo que falta</legend>
            {WEEKDAYS.map((day) => (
              <CheckField key={day} label={WEEKDAY_LABELS[day]} checked={schedule.weekdays.includes(day)} onChange={(isOn) => change({ ...schedule, weekdays: toggleDay(schedule.weekdays, day, isOn) })} />
            ))}
          </fieldset>
          <SelectField label="¿A quién le pregunta?" value={schedule.audience} onChange={(audience) => change({ ...schedule, audience })} options={AUDIENCE_OPTIONS} />
          <SelectField label="¿Cuándo pregunta?" value={schedule.moment} onChange={(moment) => change({ ...schedule, moment })} options={MOMENT_OPTIONS} hint="Nunca interrumpe una venta: aparece un aviso arriba y tú decides cuándo abrirlo." />
          {suppliers.length > 0 && (
            <details className="supplier-days">
              <summary>Días de un proveedor en particular (opcional)</summary>
              <p className="hint">Por ejemplo, el día que pasa su vendedor: ese día solo se revisa lo que él surte.</p>
              <table className="order-lines" aria-label="Días por proveedor">
                <thead>
                  <tr>
                    <th scope="col">Proveedor</th>
                    {WEEKDAYS.map((day) => (
                      <th key={day} scope="col">
                        {WEEKDAY_LABELS[day].slice(0, 2)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((supplier) => (
                    <tr key={supplier.id}>
                      <td>{supplier.name}</td>
                      {WEEKDAYS.map((day) => (
                        <td key={day}>
                          <input
                            type="checkbox"
                            aria-label={`${WEEKDAY_LABELS[day]} para ${supplier.name}`}
                            checked={supplierDaysOf(supplier.id).includes(day)}
                            onChange={(event) => toggleSupplierDay(supplier.id, day, event.target.checked)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          {!isOwner && <Field label="PIN del dueño" numeric="integer" type="password" value={pin} onChange={setPin} maxLength={8} />}
        </>
      )}
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        {onStartReview !== undefined && (
          <button type="button" className="button" tabIndex={-1} onClick={onStartReview}>
            Revisar ahora <kbd>F5</kbd>
          </button>
        )}
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy || schedule === null} onClick={save}>
          Guardar <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
