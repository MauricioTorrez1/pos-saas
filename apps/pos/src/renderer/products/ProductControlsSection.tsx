import { MoneyError, parseQuantity, type Unit } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { businessToday, PRESCRIPTION_RULE_LABELS, PRESCRIPTION_RULES, type PrescriptionRule } from '../../shared/prescription';
import { MINIMUM_BUYER_AGE, type ProductControls, type StockTracking, type TraceabilityApi } from '../../shared/traceability';
import { describeRefusal } from '../purchasing/order-form';
import { EMPTY_TRACE, readTypedTrace, TraceInputs, type TypedTrace } from '../purchasing/trace-input';
import { lotExpiryText } from '../sale/LotPickerDialog';
import { formatQuantity, unitLabel } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';

/** The ways of following a product, as the owner reads them. */
const TRACKING_LABELS: Readonly<Record<StockTracking, string>> = {
  none: 'Por cantidad (como todo)',
  lot: 'Por lote y caducidad',
  serial: 'Por número de serie',
};

interface ProductControlsSectionProps {
  readonly api: Pick<TraceabilityApi, 'controlsOf' | 'setControls' | 'registerStock'>;
  readonly productId: string;
  readonly unit: Unit;
  readonly isOwner: boolean;
  /** The PIN of an owner typed in the panel, for a cashier. */
  readonly ownerPin: string;
  /**
   * The day, `YYYY-MM-DD`, to mark expired lots. By default today in the time zone of the business, the one the register
   * picks lots with, never the time zone of the PC.
   */
  readonly today?: string;
}

/**
 * The controls of a product in its panel (F4-16, F4-17, F4-20, ADR 0148): whether it is followed by lot and expiry or by
 * serial number, and whether it is only for adults. Every product starts as a plain quantity, so the hardware store keeps
 * working as before; the owner turns a control on only for the products that need it. Once on, the stock already on the
 * shelf can be registered into lots or serials without moving the stock.
 *
 * @param props.api bridge of the traceability
 * @param props.productId the product of the panel
 * @param props.unit its unit: a serial is one piece
 * @param props.isOwner whether the person at the register is the owner
 * @param props.ownerPin the PIN of an owner, for a cashier
 * @param props.today the day; today in the time zone of the business by default
 * @returns the section
 */
export function ProductControlsSection({ api, productId, unit, isOwner, ownerPin, today = businessToday() }: ProductControlsSectionProps): ReactElement {
  const [controls, setControls] = useState<ProductControls | null>(null);
  const [tracking, setTracking] = useState<StockTracking>('none');
  const [ageRestricted, setAgeRestricted] = useState(false);
  const [prescription, setPrescription] = useState<PrescriptionRule>('none');
  const [quantity, setQuantity] = useState('');
  const [typed, setTyped] = useState<TypedTrace>(EMPTY_TRACE);
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const show = (loaded: ProductControls): void => {
    setControls(loaded);
    setTracking(loaded.tracking);
    setAgeRestricted(loaded.ageRestricted);
    setPrescription(loaded.prescription);
  };

  useEffect(
    () =>
      run(async () => {
        const loaded = await api.controlsOf(productId);
        if (loaded !== null) {
          show(loaded);
        }
      }),
    [productId],
  );

  const pinRequest = isOwner ? {} : { ownerPin };

  const save = (): void => {
    setNote(null);
    if (!isOwner && ownerPin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.setControls({ productId, tracking, ageRestricted, prescription, ...pinRequest });
      if (result.status === 'saved') {
        show(result.controls);
        setNote('Listo. La caja ya sigue el producto así.');
      } else if (result.status === 'product_not_found') {
        setMessage('El producto ya no está en el catálogo.');
      } else if (result.status === 'serial_needs_pieces') {
        setMessage('Solo un producto que se vende por pieza lleva número de serie.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  const readQuantityMilli = (): number | null => {
    if (controls?.tracking === 'serial') {
      return null;
    }
    try {
      return parseQuantity(quantity.trim(), unit).milli;
    } catch (error) {
      setMessage(error instanceof MoneyError && error.code === 'fractional_piece' ? 'Las piezas van enteras.' : 'Escribe cuánto hay de ese lote.');
      return -1;
    }
  };

  const register = (): void => {
    setNote(null);
    if (controls === null || controls.tracking === 'none') {
      return;
    }
    const quantityMilli = readQuantityMilli();
    if (quantityMilli === -1) {
      return;
    }
    const reading = readTypedTrace(controls.tracking, typed, quantityMilli ?? typed.serials.split(/[\n,]/u).filter((serial) => serial.trim() !== '').length * 1000);
    if (!reading.ok) {
      setMessage(reading.problem);
      return;
    }
    if (reading.lots === undefined && reading.serials === undefined) {
      setMessage(controls.tracking === 'lot' ? 'Escribe el lote.' : 'Escanea al menos un número de serie.');
      return;
    }
    if (!isOwner && ownerPin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.registerStock({ productId, ...(reading.lots === undefined ? {} : { lots: reading.lots }), ...(reading.serials === undefined ? {} : { serials: reading.serials }), ...pinRequest });
      if (result.status === 'saved') {
        show(result.controls);
        setTyped(EMPTY_TRACE);
        setQuantity('');
        setNote('Listo. Quedó registrado sin mover la existencia.');
      } else if (result.status === 'exceeds_stock') {
        setMessage(`Es más de lo que hay sin registrar: ${formatQuantity({ milli: result.untrackedMilli, unit })}.`);
      } else if (result.status === 'duplicate_serial') {
        setMessage(`La serie ${result.serialNumber} ya está en la caja.`);
      } else if (result.status === 'not_controlled') {
        setMessage('Guarda primero cómo se sigue el producto.');
      } else if (result.status === 'product_not_found') {
        setMessage('El producto ya no está en el catálogo.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  return (
    <section className="product-controls" aria-label="Lotes, series, edad y receta">
      <h3>Lotes, series y edad</h3>
      <label className="payment-field">
        <span>Cómo se sigue la existencia</span>
        <select aria-label="Cómo se sigue la existencia" value={tracking} onChange={(event) => setTracking(event.target.value as StockTracking)}>
          {(Object.keys(TRACKING_LABELS) as StockTracking[]).map((option) => (
            <option key={option} value={option} disabled={option === 'serial' && unit !== 'piece'}>
              {TRACKING_LABELS[option]}
            </option>
          ))}
        </select>
      </label>
      <label className="checkbox-field">
        <input type="checkbox" checked={ageRestricted} onChange={(event) => setAgeRestricted(event.target.checked)} /> Solo para mayores de {MINIMUM_BUYER_AGE} años (la caja pide confirmar la edad al cobrar)
      </label>
      <label className="payment-field">
        <span>Receta médica</span>
        <select aria-label="Receta médica" value={prescription} onChange={(event) => setPrescription(event.target.value as PrescriptionRule)}>
          {PRESCRIPTION_RULES.map((rule) => (
            <option key={rule} value={rule}>
              {PRESCRIPTION_RULE_LABELS[rule]}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="button" disabled={isBusy || controls === null} onClick={save}>
        Guardar controles
      </button>
      {controls !== null && controls.tracking !== 'none' && (
        <>
          <p>
            Sin registrar en {controls.tracking === 'lot' ? 'lotes' : 'series'}: {formatQuantity({ milli: controls.untrackedMilli, unit })} de {formatQuantity({ milli: controls.stockMilli, unit })}.
          </p>
          {controls.lots.length > 0 && (
            <ul aria-label="Lotes en existencia">
              {controls.lots.map((lot) => (
                <li key={lot.lotId}>
                  Lote {lot.code} · {lotExpiryText(lot, today)} · quedan {formatQuantity({ milli: lot.quantityMilli, unit })}
                </li>
              ))}
            </ul>
          )}
          {controls.serialsInStock.length > 0 && <p aria-label="Series en existencia">Series en tienda: {controls.serialsInStock.join(', ')}</p>}
          {controls.untrackedMilli > 0 && (
            <div className="product-controls-register">
              {controls.tracking === 'lot' && <Field label={`Cuánto hay de ese lote (${unitLabel(unit)})`} numeric={unit === 'piece' ? 'integer' : 'decimal'} value={quantity} onChange={setQuantity} maxLength={12} />}
              <TraceInputs tracking={controls.tracking} productName={controls.productName} typed={typed} onChange={(patch) => setTyped((previous) => ({ ...previous, ...patch }))} />
              <button type="button" className="button" disabled={isBusy} onClick={register}>
                Registrar lo que ya hay
              </button>
            </div>
          )}
        </>
      )}
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <Message text={message} />
    </section>
  );
}
