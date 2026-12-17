import { MoneyError, parseQuantity, type Unit } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import { formatUnits, weighPieces } from '../../shared/packaging';
import { unitLabel } from '../sale/format';
import { Field } from '../ui/form-parts';

/** What the calibration says about one piece, ready for the form of the presentation. */
export interface CalibratedPiece {
  /** What one piece holds, in thousandths of the base unit. */
  readonly unitsMilli: number;
  /** What the panel tells the owner about it. */
  readonly message: string;
}

/**
 * Reads what was typed to calibrate a piece: how many pieces were weighed and what they weighed together (E1-75, ADR 0109).
 *
 * @param piecesText how many pieces, as typed
 * @param weightText what they weighed, as typed, in the base unit
 * @param unit the measured base unit of the product
 * @returns the weight of one piece with a message, or the problem in Spanish
 */
export function readCalibration(piecesText: string, weightText: string, unit: Unit): CalibratedPiece | string {
  const pieces = Number(piecesText.trim());
  if (piecesText.trim() === '' || !Number.isSafeInteger(pieces) || pieces <= 0) {
    return 'Escribe cuántas piezas pesaste, entero, por ejemplo 100.';
  }
  let totalMilli: number;
  try {
    totalMilli = parseQuantity(weightText.trim(), unit).milli;
  } catch (error) {
    if (error instanceof MoneyError) {
      return `Escribe lo que pesaron en ${unitLabel(unit)}, por ejemplo 1.2.`;
    }
    throw error;
  }
  if (totalMilli === 0) {
    return `Escribe lo que pesaron en ${unitLabel(unit)}, mayor que cero.`;
  }
  const weighing = weighPieces(totalMilli, pieces);
  if (weighing.status === 'too_light') {
    return `Cada pieza pesa menos de 0.001 ${unitLabel(unit)}. Pesa más piezas juntas o véndelo por ${unitLabel(unit)}.`;
  }
  const each = `Cada pieza pesa ${formatUnits(weighing.unitsMilli)} ${unitLabel(unit)}.`;
  return {
    unitsMilli: weighing.unitsMilli,
    message: weighing.isRoughlyRounded
      ? `${each} Es redondeado al milésimo, así que la existencia por pieza será aproximada; cuenta por peso al hacer inventario.`
      : each,
  };
}

interface PieceCalibrationProps {
  readonly unit: Unit;
  /** Receives the weight of one piece, to fill the units of the presentation. */
  readonly onCalibrated: (piece: CalibratedPiece) => void;
}

/**
 * «Calibrar: pesa N piezas» in the form of a presentation of a measured product (E1-75, ADR 0109): weigh 100 nails, type
 * 100 and 1.2, and the presentation holds 0.012 kg. Weighing many at once keeps the rounding to the gram small.
 *
 * @param props.unit the base unit of the product
 * @param props.onCalibrated receives the weight of one piece
 * @returns the section
 */
export function PieceCalibration({ unit, onCalibrated }: PieceCalibrationProps): ReactElement {
  const [pieces, setPieces] = useState('');
  const [weight, setWeight] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const calibrate = (): void => {
    const read = readCalibration(pieces, weight, unit);
    if (typeof read === 'string') {
      setProblem(read);
      return;
    }
    setProblem(null);
    onCalibrated(read);
  };

  return (
    <fieldset className="piece-calibration" aria-label="Calibrar por pieza">
      <legend>Calibrar: pesa varias piezas</legend>
      <p className="dialog-hint">Para venderlo por pieza: pesa varias juntas (por ejemplo 100) y la caja calcula lo que pesa una.</p>
      <Field label="Piezas que pesaste" numeric="integer" value={pieces} onChange={setPieces} />
      <Field label={`Lo que pesaron (${unitLabel(unit)})`} numeric="decimal" value={weight} onChange={setWeight} onEnter={calibrate} />
      <button type="button" className="button" tabIndex={-1} onClick={calibrate}>
        Calcular una pieza
      </button>
      {problem !== null && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </fieldset>
  );
}
