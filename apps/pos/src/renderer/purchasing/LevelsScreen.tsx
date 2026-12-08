import { parseQuantity, type Unit } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import { DEFAULT_COUNT_PRODUCTS, type CountSelection, type LevelSheetLine, type SetReorderLevelsRequest } from '../../shared/cycle-count';
import type { PurchasingApi } from '../../shared/supplier-order';
import { formatQuantity } from '../sale/format';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { readCountSize, SELECTION_OPTIONS } from './CycleCountScreen';
import { describeRefusal, quantityInputText } from './order-form';
import { signedQuantity } from './ReorderReportScreen';

/** What was typed for the levels of one product. */
interface TypedLevels {
  readonly minimum: string;
  readonly reorderPoint: string;
  readonly maximum: string;
}

type LevelsToSave = SetReorderLevelsRequest['levels'][number];

/**
 * Reads the levels typed for a product. An empty minimum leaves the product as it was.
 *
 * @param productId the product
 * @param unit its unit
 * @param typed what the person typed
 * @returns the levels to save, null to leave it, or the problem in Spanish
 */
export function readTypedLevels(productId: string, unit: Unit, typed: TypedLevels): { readonly ok: true; readonly levels: LevelsToSave | null } | { readonly ok: false; readonly problem: string } {
  const read = (text: string): number | null | 'invalid' => {
    if (text.trim() === '') {
      return null;
    }
    try {
      return parseQuantity(text.trim(), unit).milli;
    } catch {
      return 'invalid';
    }
  };
  const minimum = read(typed.minimum);
  const reorderPoint = read(typed.reorderPoint);
  const maximum = read(typed.maximum);
  if (minimum === 'invalid' || reorderPoint === 'invalid' || maximum === 'invalid') {
    return { ok: false, problem: unit === 'piece' ? 'Las piezas van enteras.' : 'Escribe solo números, con hasta 3 decimales.' };
  }
  if (minimum === null) {
    return { ok: true, levels: null };
  }
  if (minimum <= 0) {
    return { ok: false, problem: 'El mínimo va arriba de cero.' };
  }
  if (reorderPoint !== null && reorderPoint < minimum) {
    return { ok: false, problem: 'El punto de reorden no puede quedar abajo del mínimo.' };
  }
  if (maximum !== null && maximum <= Math.max(minimum, reorderPoint ?? 0)) {
    return { ok: false, problem: 'El máximo va arriba del mínimo y del punto de reorden.' };
  }
  return { ok: true, levels: { productId, minimumMilli: minimum, reorderPointMilli: reorderPoint, maximumMilli: maximum } };
}

function textOf(milli: number | null, unit: Unit): string {
  return milli === null ? '' : quantityInputText(milli, unit);
}

interface LevelsScreenProps {
  readonly api: PurchasingApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to save. */
  readonly isOwner: boolean;
  readonly onBack: () => void;
}

/**
 * Minimums and maximums in bulk (F2-16, ADR 0095): choose products like a count, see their stock and what they sell per day,
 * and save the levels of all of them with one approval.
 *
 * @param props.api bridge of the purchases
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onBack goes back to the orders
 * @returns the screen, to put inside a dialog
 */
export function LevelsScreen({ api, isOwner, onBack }: LevelsScreenProps): ReactElement {
  const [selection, setSelection] = useState<CountSelection>('low_stock');
  const [text, setText] = useState('');
  const [size, setSize] = useState(String(DEFAULT_COUNT_PRODUCTS));
  const [lines, setLines] = useState<readonly LevelSheetLine[] | null>(null);
  const [typed, setTyped] = useState<Readonly<Record<string, TypedLevels>>>({});
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const load = (): void => {
    const chosenSize = readCountSize(size);
    if (chosenSize === null || (selection === 'search' && text.trim() === '')) {
      setMessage(chosenSize === null ? 'Escribe cuántos productos, de 1 a 100.' : 'Escribe qué buscar.');
      return;
    }
    run(async () => {
      const loaded = await api.levelSheet({ selection, text: selection === 'search' ? text.trim() : null, size: chosenSize });
      setLines(loaded);
      setTyped(
        Object.fromEntries(
          loaded.map((line) => [line.productId, { minimum: textOf(line.minimumMilli, line.unit), reorderPoint: textOf(line.reorderPointMilli, line.unit), maximum: textOf(line.maximumMilli, line.unit) }]),
        ),
      );
      setMessage(loaded.length === 0 ? 'Ningún producto cumple con eso.' : null);
    });
  };

  const change = (productId: string, field: keyof TypedLevels, value: string): void =>
    setTyped((previous) => ({ ...previous, [productId]: { ...(previous[productId] ?? { minimum: '', reorderPoint: '', maximum: '' }), [field]: value } }));

  const save = (): void => {
    if (lines === null) {
      load();
      return;
    }
    const levels: LevelsToSave[] = [];
    for (const line of lines) {
      const read = readTypedLevels(line.productId, line.unit, typed[line.productId] ?? { minimum: '', reorderPoint: '', maximum: '' });
      if (!read.ok) {
        setMessage(`${line.name}: ${read.problem}`);
        return;
      }
      const unchanged = read.levels !== null && read.levels.minimumMilli === line.minimumMilli && read.levels.reorderPointMilli === line.reorderPointMilli && read.levels.maximumMilli === line.maximumMilli;
      if (read.levels !== null && !unchanged) {
        levels.push(read.levels);
      }
    }
    if (levels.length === 0) {
      setMessage('No cambiaste ningún nivel.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.setReorderLevels({ levels, ...(isOwner ? {} : { ownerPin: pin }) });
      setPin('');
      if (result.status === 'saved') {
        setMessage(`Listo: se guardaron los niveles de ${result.saved} ${result.saved === 1 ? 'producto' : 'productos'}.`);
        setLines((previous) =>
          previous?.map((line) => {
            const saved = levels.find((level) => level.productId === line.productId);
            return saved === undefined ? line : { ...line, minimumMilli: saved.minimumMilli, reorderPointMilli: saved.reorderPointMilli, maximumMilli: saved.maximumMilli };
          }) ?? null,
        );
      } else if (result.status === 'product_not_found') {
        setMessage('Uno de los productos ya no está.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  useWindowKeys({ F2: save, F3: load, Escape: onBack }, isBusy);

  return (
    <>
      <h2 id="order-title">Mínimos y máximos</h2>
      <p>Elige productos, mira cuánto hay y cuánto venden al día, y pon el mínimo, el punto de reorden y el máximo de todos a la vez. Un mínimo vacío deja el producto como estaba.</p>
      <SelectField label="Qué productos" value={selection} onChange={setSelection} options={SELECTION_OPTIONS} />
      {selection === 'search' && <Field label="Buscar" value={text} onChange={setText} maxLength={100} />}
      <Field label="Cuántos productos" numeric="integer" value={size} onChange={setSize} maxLength={3} />
      {lines !== null && lines.length > 0 && (
        <table className="order-lines" aria-label="Niveles">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col">Hay</th>
              <th scope="col">Venta diaria</th>
              <th scope="col">Mínimo</th>
              <th scope="col">Reordenar en</th>
              <th scope="col">Máximo</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.productId}>
                <td>{line.name}</td>
                <td>{signedQuantity(line.stockMilli, line.unit)}</td>
                <td>{line.dailySalesMilli === 0 ? '—' : formatQuantity({ milli: line.dailySalesMilli, unit: line.unit })}</td>
                {(['minimum', 'reorderPoint', 'maximum'] as const).map((field) => (
                  <td key={field}>
                    <input
                      className="cart-input"
                      aria-label={`${field === 'minimum' ? 'Mínimo' : field === 'reorderPoint' ? 'Reordenar en' : 'Máximo'} de ${line.name}`}
                      inputMode="decimal"
                      value={typed[line.productId]?.[field] ?? ''}
                      onChange={(event) => change(line.productId, field, event.target.value)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!isOwner && lines !== null && lines.length > 0 && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={load}>
          Mostrar productos <kbd>F3</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy || lines === null} onClick={save}>
          Guardar niveles <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
