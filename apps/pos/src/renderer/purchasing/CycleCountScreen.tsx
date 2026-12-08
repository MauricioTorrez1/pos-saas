import { formatCents, parseQuantity, type Unit } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  DEFAULT_COUNT_PRODUCTS,
  formatCountFolio,
  MAX_COUNT_PRODUCTS,
  type CountReview,
  type CountSelection,
  type CountSheet,
  type OpenCount,
} from '../../shared/cycle-count';
import type { PurchasingApi } from '../../shared/supplier-order';
import { formatQuantity, formatSaleMoment } from '../sale/format';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal, quantityInputText } from './order-form';
import { signedQuantity } from './ReorderReportScreen';

/** How each way of choosing products reads on the screen. */
export const SELECTION_OPTIONS: readonly { readonly value: CountSelection; readonly label: string }[] = [
  { value: 'search', label: 'Buscar por nombre o código' },
  { value: 'abc', label: 'Lo que más vende (clase A)' },
  { value: 'random', label: 'Al azar' },
  { value: 'low_stock', label: 'Lo que está bajo' },
];

/**
 * Reads how many products to take.
 *
 * @param text what the person typed
 * @returns a whole number from 1 to 100, or null
 */
export function readCountSize(text: string): number | null {
  const size = Number.parseInt(text.trim(), 10);
  return /^\d+$/.test(text.trim()) && size >= 1 && size <= MAX_COUNT_PRODUCTS ? size : null;
}

/**
 * Reads a counted quantity: empty means the line was not counted.
 *
 * @param text what the person typed
 * @param unit the unit of the product
 * @returns the quantity in thousandths, null when empty, or the problem in Spanish
 */
export function readCounted(text: string, unit: Unit): { readonly ok: true; readonly milli: number | null } | { readonly ok: false; readonly problem: string } {
  if (text.trim() === '') {
    return { ok: true, milli: null };
  }
  try {
    return { ok: true, milli: parseQuantity(text.trim(), unit).milli };
  } catch {
    return { ok: false, problem: unit === 'piece' ? 'Las piezas van enteras.' : 'Escribe solo números, con hasta 3 decimales.' };
  }
}

/** A difference in cents with its sign, such as "−$120.00". */
function signedCents(cents: number): string {
  return cents < 0 ? `−${formatCents(-cents)}` : formatCents(cents);
}

type Step = { readonly kind: 'choose' } | { readonly kind: 'count'; readonly sheet: CountSheet } | { readonly kind: 'review'; readonly review: CountReview };

interface CycleCountScreenProps {
  readonly api: PurchasingApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to approve. */
  readonly isOwner: boolean;
  readonly onBack: () => void;
}

/**
 * The cycle count (F2-16, ADR 0096): choose a few products, count them blind (the screen never says what the register has),
 * review the differences against the moment the count started, and approve them as adjustments with the reason of the count.
 *
 * @param props.api bridge of the purchases and the stock
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onBack goes back to the orders
 * @returns the screen, to put inside a dialog
 */
export function CycleCountScreen({ api, isOwner, onBack }: CycleCountScreenProps): ReactElement {
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [open, setOpen] = useState<readonly OpenCount[]>([]);
  const [selection, setSelection] = useState<CountSelection>('search');
  const [text, setText] = useState('');
  const [size, setSize] = useState(String(DEFAULT_COUNT_PRODUCTS));
  const [typed, setTyped] = useState<Readonly<Record<number, string>>>({});
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => run(async () => setOpen(await api.openCounts())), []);

  const showSheet = (sheet: CountSheet): void => {
    setTyped(Object.fromEntries(sheet.lines.map((line) => [line.lineNumber, line.countedMilli === null ? '' : quantityInputText(line.countedMilli, line.unit)])));
    setStep({ kind: 'count', sheet });
    setMessage(null);
  };

  const start = (): void => {
    const chosenSize = readCountSize(size);
    if (chosenSize === null) {
      setMessage(`Escribe cuántos productos, de 1 a ${MAX_COUNT_PRODUCTS}.`);
      return;
    }
    if (selection === 'search' && text.trim() === '') {
      setMessage('Escribe qué buscar.');
      return;
    }
    run(async () => {
      const result = await api.startCount({ selection, text: selection === 'search' ? text.trim() : null, size: chosenSize });
      if (result.status === 'started') {
        showSheet(result.sheet);
      } else {
        setMessage('Ningún producto cumple con eso.');
      }
    });
  };

  const resume = (countId: string): void =>
    run(async () => {
      const sheet = await api.countSheet(countId);
      if (sheet !== null) {
        showSheet(sheet);
      }
    });

  const save = (sheet: CountSheet): void => {
    const lines: { lineNumber: number; countedMilli: number | null }[] = [];
    for (const line of sheet.lines) {
      const read = readCounted(typed[line.lineNumber] ?? '', line.unit);
      if (!read.ok) {
        setMessage(`${line.name}: ${read.problem}`);
        return;
      }
      lines.push({ lineNumber: line.lineNumber, countedMilli: read.milli });
    }
    run(async () => {
      const result = await api.saveCount({ countId: sheet.id, lines });
      if (result.status === 'saved') {
        setStep({ kind: 'review', review: result.review });
        setMessage(null);
      } else {
        setMessage('Ese conteo ya se cerró.');
      }
    });
  };

  const approve = (review: CountReview): void => {
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.approveCount({ countId: review.id, ...(isOwner ? {} : { ownerPin: pin }) });
      setPin('');
      if (result.status === 'approved') {
        setStep({ kind: 'choose' });
        setOpen(await api.openCounts());
        setMessage(
          result.adjustedLines === 0
            ? `${formatCountFolio(review.folio)} quedó aprobado: todo cuadró.`
            : `${formatCountFolio(review.folio)} quedó aprobado: ${result.adjustedLines} ajustes por ${signedCents(result.netDifferenceCents)}.`,
        );
      } else if (result.status === 'nothing_counted') {
        setMessage('Cuenta al menos un producto.');
      } else if (result.status === 'closed' || result.status === 'not_found') {
        setMessage('Ese conteo ya se cerró.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  const discard = (countId: string): void =>
    run(async () => {
      await api.discardCount({ countId });
      setStep({ kind: 'choose' });
      setOpen(await api.openCounts());
      setMessage('El conteo se descartó sin tocar el inventario.');
    });

  const back = (): void => {
    if (step.kind === 'review') {
      resume(step.review.id);
    } else if (step.kind === 'count') {
      setStep({ kind: 'choose' });
      run(async () => setOpen(await api.openCounts()));
    } else {
      onBack();
    }
  };

  useWindowKeys(
    {
      F2: step.kind === 'choose' ? start : step.kind === 'count' ? () => save(step.sheet) : () => approve(step.review),
      F8: step.kind === 'choose' ? undefined : () => discard(step.kind === 'count' ? step.sheet.id : step.review.id),
      Escape: back,
    },
    isBusy,
  );

  return (
    <>
      <h2 id="order-title">
        {step.kind === 'choose' ? 'Conteo cíclico' : step.kind === 'count' ? `Contar ${formatCountFolio(step.sheet.folio)}` : `Revisar ${formatCountFolio(step.review.folio)}`}
      </h2>
      {step.kind === 'choose' && (
        <>
          <p>Cuenta unos cuantos productos a la vez. La pantalla no dice cuántos debería haber: cuenta lo que ves en el anaquel y después revisas las diferencias.</p>
          <SelectField label="Qué contar" value={selection} onChange={setSelection} options={SELECTION_OPTIONS} />
          {selection === 'search' && <Field label="Buscar" value={text} onChange={setText} maxLength={100} autoFocus />}
          <Field label="Cuántos productos" numeric="integer" value={size} onChange={setSize} maxLength={3} />
          {open.length > 0 && (
            <ul className="cash-actions" aria-label="Conteos abiertos">
              {open.map((count) => (
                <li key={count.id}>
                  <button type="button" className="button" disabled={isBusy} onClick={() => resume(count.id)}>
                    {formatCountFolio(count.folio)} · {count.countedLines} de {count.lineCount} contados · {formatSaleMoment(count.startedAt)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {step.kind === 'count' && (
        <table className="order-lines" aria-label="Productos a contar">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col">Código</th>
              <th scope="col">Contado</th>
            </tr>
          </thead>
          <tbody>
            {step.sheet.lines.map((line) => (
              <tr key={line.lineNumber}>
                <td>{line.name}</td>
                <td>{line.barcode ?? '—'}</td>
                <td>
                  <input
                    className="cart-input"
                    aria-label={`Contado de ${line.name}`}
                    inputMode="decimal"
                    value={typed[line.lineNumber] ?? ''}
                    onChange={(event) => setTyped((previous) => ({ ...previous, [line.lineNumber]: event.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {step.kind === 'review' && (
        <>
          <table className="order-lines" aria-label="Diferencias del conteo">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Había</th>
                <th scope="col">Contado</th>
                <th scope="col">Diferencia</th>
                <th scope="col">Valor</th>
              </tr>
            </thead>
            <tbody>
              {step.review.lines.map((line) => (
                <tr key={line.lineNumber} className={line.differenceMilli !== 0 ? 'reorder-urgent' : undefined}>
                  <td>
                    {line.name}
                    {line.movedSinceStart ? ' · se movió durante el conteo' : ''}
                  </td>
                  <td>{signedQuantity(line.expectedMilli, line.unit)}</td>
                  <td>{line.countedMilli === null ? 'sin contar' : formatQuantity({ milli: line.countedMilli, unit: line.unit })}</td>
                  <td>{line.differenceMilli === 0 ? '—' : `${line.differenceMilli > 0 ? '+' : ''}${signedQuantity(line.differenceMilli, line.unit)}`}</td>
                  <td className="order-amount">{line.differenceCents === null ? 'sin costo' : line.differenceCents === 0 ? '—' : signedCents(line.differenceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="order-amount">Diferencia total: {signedCents(step.review.netDifferenceCents)}</p>
          {!isOwner && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
        </>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={back}>
          {step.kind === 'review' ? 'Volver a contar' : 'Volver'} <kbd>Esc</kbd>
        </button>
        {step.kind !== 'choose' && (
          <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={() => discard(step.kind === 'count' ? step.sheet.id : step.review.id)}>
            Descartar <kbd>F8</kbd>
          </button>
        )}
        <button
          type="button"
          className="button button-primary"
          tabIndex={-1}
          disabled={isBusy}
          onClick={step.kind === 'choose' ? start : step.kind === 'count' ? () => save(step.sheet) : () => approve(step.review)}
        >
          {step.kind === 'choose' ? 'Empezar conteo' : step.kind === 'count' ? 'Revisar diferencias' : 'Aprobar ajustes'} <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
