import type { ReactElement } from 'react';

import type { TraceProblem } from '../../shared/purchase-receipt';
import {
  isCalendarDay,
  MAX_LOT_CODE_LENGTH,
  MAX_SERIAL_LENGTH,
  MAX_TRACE_ENTRIES,
  normalizeLotCode,
  normalizeSerial,
  type LotEntry,
  type StockTracking,
} from '../../shared/traceability';

/** What was typed about the lot or the serials of an arriving line (F4-16, F4-17). */
export interface TypedTrace {
  readonly lotCode: string;
  /** The day as a date input gives it, `YYYY-MM-DD`, or empty. */
  readonly expiresOn: string;
  /** One serial per line, as a scanner types them. */
  readonly serials: string;
}

/** Nothing typed yet. */
export const EMPTY_TRACE: TypedTrace = { lotCode: '', expiresOn: '', serials: '' };

/** The lots or serials to send with a line, or what to fix. */
export type TraceReading =
  | { readonly ok: true; readonly lots?: readonly LotEntry[]; readonly serials?: readonly string[] }
  | { readonly ok: false; readonly problem: string };

/**
 * Splits what a scanner typed into serials: one per line or separated by commas, in capitals and without repeats removed,
 * so a repeated scan shows as a problem instead of disappearing.
 *
 * @param text the typed serials
 * @returns the serials, without the empty ones
 */
export function splitSerials(text: string): string[] {
  return text
    .split(/[\n,]/u)
    .map(normalizeSerial)
    .filter((serial) => serial !== '');
}

/**
 * Reads the lot or the serials typed for an arriving line. Both are optional: a line of a followed product that arrives
 * without them adds to the stock that is in no lot, so receiving is never blocked (ADR 0148). One lot covers the whole line;
 * serials must be one per piece and never repeated.
 *
 * @param tracking how the product is followed
 * @param typed what the person typed
 * @param quantityMilli what arrived, in thousandths of the unit
 * @returns the lots or serials to send, or the problem in Spanish
 */
export function readTypedTrace(tracking: StockTracking | undefined, typed: TypedTrace, quantityMilli: number): TraceReading {
  if (tracking === 'lot') {
    const code = normalizeLotCode(typed.lotCode);
    if (code === '') {
      return typed.expiresOn === '' ? { ok: true } : { ok: false, problem: 'Escribe el lote de esa caducidad.' };
    }
    if (code.length > MAX_LOT_CODE_LENGTH) {
      return { ok: false, problem: `El lote lleva hasta ${MAX_LOT_CODE_LENGTH} caracteres.` };
    }
    if (typed.expiresOn !== '' && !isCalendarDay(typed.expiresOn)) {
      return { ok: false, problem: 'Revisa la fecha de caducidad.' };
    }
    return { ok: true, lots: [{ code, expiresOn: typed.expiresOn === '' ? null : typed.expiresOn, quantityMilli }] };
  }
  if (tracking === 'serial') {
    const serials = splitSerials(typed.serials);
    if (serials.length === 0) {
      return { ok: true };
    }
    if (serials.length > MAX_TRACE_ENTRIES || serials.some((serial) => serial.length > MAX_SERIAL_LENGTH)) {
      return { ok: false, problem: `Cada número de serie lleva hasta ${MAX_SERIAL_LENGTH} caracteres.` };
    }
    const repeated = serials.find((serial, index) => serials.indexOf(serial) !== index);
    if (repeated !== undefined) {
      return { ok: false, problem: `La serie ${repeated} está repetida.` };
    }
    if (serials.length * 1000 !== quantityMilli) {
      return { ok: false, problem: `Llegaron ${quantityMilli / 1000} piezas y hay ${serials.length} números de serie.` };
    }
    return { ok: true, serials };
  }
  return { ok: true };
}

/**
 * Says why the register refused the lots or serials of a line.
 *
 * @param productName the product of the line
 * @param problem what did not match
 * @returns a sentence in Spanish
 */
export function describeTraceProblem(productName: string, problem: TraceProblem): string {
  switch (problem) {
    case 'lots_do_not_add_up':
      return `${productName}: los lotes no suman lo que llegó.`;
    case 'serials_do_not_add_up':
      return `${productName}: debe haber un número de serie por pieza.`;
    case 'duplicate_serial':
      return `${productName}: uno de los números de serie ya está en la caja.`;
  }
}

interface TraceInputsProps {
  readonly tracking: StockTracking | undefined;
  readonly productName: string;
  readonly typed: TypedTrace;
  readonly onChange: (patch: Partial<TypedTrace>) => void;
}

/**
 * The lot and expiry, or the serials, of an arriving line. A plain product shows nothing, so receiving the hardware of
 * every day takes no extra step (RNF-13).
 *
 * @param props.tracking how the product is followed
 * @param props.productName for the labels a screen reader says
 * @param props.typed what was typed
 * @param props.onChange receives what changed
 * @returns the inputs, or nothing for a plain product
 */
export function TraceInputs({ tracking, productName, typed, onChange }: TraceInputsProps): ReactElement | null {
  if (tracking === 'lot') {
    return (
      <span className="trace-inputs">
        <input
          className="order-input"
          aria-label={`Lote de ${productName}`}
          placeholder="Lote"
          autoComplete="off"
          maxLength={MAX_LOT_CODE_LENGTH}
          value={typed.lotCode}
          onChange={(event) => onChange({ lotCode: event.target.value })}
        />
        <input
          className="order-input"
          type="date"
          aria-label={`Caducidad de ${productName}`}
          value={typed.expiresOn}
          onChange={(event) => onChange({ expiresOn: event.target.value })}
        />
      </span>
    );
  }
  if (tracking === 'serial') {
    return (
      <textarea
        className="trace-serials"
        aria-label={`Números de serie de ${productName}`}
        placeholder="Un número de serie por renglón"
        rows={2}
        value={typed.serials}
        onChange={(event) => onChange({ serials: event.target.value })}
      />
    );
  }
  return null;
}
