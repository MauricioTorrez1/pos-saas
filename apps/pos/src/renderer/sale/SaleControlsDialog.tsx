import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';

import { prescriptionProblem, type SalePrescription } from '../../shared/prescription';
import { MAX_SERIAL_LENGTH, MINIMUM_BUYER_AGE, normalizeSerial, type SerialCheck } from '../../shared/traceability';

/** A line of a product sold by serial number, with the serials it needs. */
export interface SerialLineNeed {
  readonly lineKey: string;
  readonly productId: string;
  readonly productName: string;
  /** How many serials: one per piece of the line. */
  readonly count: number;
  /** The serials already chosen for the line in this sale. */
  readonly serials: readonly string[];
}

interface SaleControlsDialogProps {
  /** Whether the sale carries a product for adults and the cashier has not confirmed it yet (F4-20). */
  readonly needsAge: boolean;
  /** The lines that still need their serials (F4-17). */
  readonly serialLines: readonly SerialLineNeed[];
  readonly checkSerial: (productId: string, serialNumber: string) => Promise<SerialCheck>;
  /**
   * Whether the sale needs the medical prescription, and whether the pharmacy keeps it (F4-21, ADR 0157); null when it
   * does not.
   */
  readonly prescription?: { readonly retained: boolean } | null;
  /** The local day of the register, `YYYY-MM-DD`, to check the date of the prescription. */
  readonly today?: string;
  /** Called with the serials of each line once everything is in place, and the age confirmed when it was asked. */
  readonly onConfirm: (serialsByLine: Readonly<Record<string, readonly string[]>>, prescription: SalePrescription | null) => void;
  readonly onCancel: () => void;
}

/**
 * Says why a scanned serial cannot go on the sale, or null when it can.
 *
 * @param check what the register knows of the serial
 * @param serial the serial
 * @returns the problem in Spanish, or null
 */
export function serialProblem(check: SerialCheck, serial: string): string | null {
  switch (check.status) {
    case 'sold':
      return `La serie ${serial} ya se vendió y no ha regresado.`;
    case 'other_product':
      return `La serie ${serial} es de ${check.productName}.`;
    default:
      return null;
  }
}

/**
 * What a sale needs before it is charged, asked once and together (RNF-13): the serial of each piece of a product sold by
 * serial number, scanned one after another, and the confirmation that the buyer of a product for adults is of age. The
 * confirmation never needs the internet, so a cash sale goes on offline (ADR 0148). A plain sale never sees this dialog.
 *
 * Enter adds the serial typed in the box; with the box empty it confirms. Esc goes back to the sale.
 *
 * @param props.needsAge whether to ask for the age of the buyer
 * @param props.serialLines the lines that need serials
 * @param props.checkSerial asks the register whether a serial can be sold
 * @param props.onConfirm receives the serials by line
 * @param props.onCancel goes back to the sale
 * @returns the dialog
 */
export function SaleControlsDialog({ needsAge, serialLines, checkSerial, prescription = null, today = localToday(), onConfirm, onCancel }: SaleControlsDialogProps): ReactElement {
  const [doctorName, setDoctorName] = useState('');
  const [doctorLicense, setDoctorLicense] = useState('');
  const [issuedOn, setIssuedOn] = useState(today);
  const [folio, setFolio] = useState('');
  const [retained, setRetained] = useState(prescription?.retained ?? false);
  const typedPrescription: SalePrescription | null =
    prescription === null ? null : { doctorName, doctorLicense, issuedOn, ...(folio.trim() === '' ? {} : { folio }), retained: retained || prescription.retained };
  const prescriptionIssue = typedPrescription === null ? null : prescriptionProblem(typedPrescription, today, prescription?.retained ?? false);
  const [serials, setSerials] = useState<Record<string, readonly string[]>>(() => Object.fromEntries(serialLines.map((line) => [line.lineKey, line.serials.slice(0, line.count)])));
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const doctorRef = useRef<HTMLInputElement>(null);

  const current = serialLines.find((line) => (serials[line.lineKey]?.length ?? 0) < line.count);
  const isComplete = current === undefined && prescriptionIssue === null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
    if (serialLines.length > 0) {
      inputRef.current?.focus();
    } else {
      doctorRef.current?.focus();
    }
  }, [serialLines.length]);

  const addSerial = async (): Promise<void> => {
    if (current === undefined || isChecking) {
      return;
    }
    const serial = normalizeSerial(text);
    if (Object.values(serials).some((chosen) => chosen.includes(serial))) {
      setProblem(`La serie ${serial} ya está en esta venta.`);
      return;
    }
    setIsChecking(true);
    try {
      const found = serialProblem(await checkSerial(current.productId, serial), serial);
      if (found === null) {
        setSerials((previous) => ({ ...previous, [current.lineKey]: [...(previous[current.lineKey] ?? []), serial] }));
        setText('');
      }
      setProblem(found);
    } catch {
      setProblem('No pudimos revisar la serie. Intenta otra vez.');
    } finally {
      setIsChecking(false);
      inputRef.current?.focus();
    }
  };

  const remove = (lineKey: string, serial: string): void => {
    setSerials((previous) => ({ ...previous, [lineKey]: (previous[lineKey] ?? []).filter((chosen) => chosen !== serial) }));
    inputRef.current?.focus();
  };

  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (text.trim() !== '') {
          void addSerial();
        } else if (isComplete) {
          onConfirm(serials, typedPrescription);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return (
    <dialog ref={dialogRef} className="payment sale-controls" aria-labelledby="sale-controls-title" closedby="none">
      <h2 id="sale-controls-title">Antes de cobrar</h2>
      {serialLines.map((line) => {
        const chosen = serials[line.lineKey] ?? [];
        return (
          <section key={line.lineKey} aria-label={`Series de ${line.productName}`}>
            <p>
              <strong>{line.productName}</strong>: {chosen.length} de {line.count} {line.count === 1 ? 'serie' : 'series'}
            </p>
            {chosen.length > 0 && (
              <ul className="sale-controls-serials">
                {chosen.map((serial) => (
                  <li key={serial}>
                    {serial}{' '}
                    <button type="button" className="button-link" tabIndex={-1} aria-label={`Quitar la serie ${serial}`} onClick={() => remove(line.lineKey, serial)}>
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {current !== undefined && (
        <label className="payment-field">
          <span>Escanea el número de serie de {current.productName}</span>
          <input
            ref={inputRef}
            aria-label="Número de serie"
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={MAX_SERIAL_LENGTH}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      )}
      {prescription !== null && (
        <fieldset className="sale-controls-prescription" aria-label="Receta médica">
          <legend>Receta médica</legend>
          <label className="payment-field">
            <span>Nombre del médico</span>
            <input ref={doctorRef} aria-label="Nombre del médico" type="text" autoComplete="off" maxLength={120} value={doctorName} onChange={(event) => setDoctorName(event.target.value)} />
          </label>
          <label className="payment-field">
            <span>Cédula profesional</span>
            <input aria-label="Cédula profesional" type="text" inputMode="numeric" autoComplete="off" maxLength={8} value={doctorLicense} onChange={(event) => setDoctorLicense(event.target.value.replace(/\D/g, ''))} />
          </label>
          <label className="payment-field">
            <span>Fecha de la receta</span>
            <input aria-label="Fecha de la receta" type="date" max={today} value={issuedOn} onChange={(event) => setIssuedOn(event.target.value)} />
          </label>
          <label className="payment-field">
            <span>Folio (opcional)</span>
            <input aria-label="Folio de la receta" type="text" autoComplete="off" maxLength={40} value={folio} onChange={(event) => setFolio(event.target.value)} />
          </label>
          <label className="checkbox">
            <input type="checkbox" aria-label="Se retiene la receta" checked={retained || prescription.retained} disabled={prescription.retained} onChange={(event) => setRetained(event.target.checked)} />
            {prescription.retained ? 'Se retiene la receta: este medicamento lo exige.' : 'Se retiene la receta'}
          </label>
          {prescriptionIssue !== null && doctorName !== '' && (
            <p className="notice" role="status">
              {prescriptionIssue}
            </p>
          )}
        </fieldset>
      )}
      {problem !== null && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {needsAge && (
        <p className="notice notice-info" role="note">
          Esta venta lleva productos solo para mayores de {MINIMUM_BUYER_AGE} años. Confirma que el comprador es mayor de edad; queda registrado con tu nombre.
        </p>
      )}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={!isComplete} onClick={() => onConfirm(serials, typedPrescription)}>
          {needsAge ? 'Es mayor de edad · cobrar' : 'Cobrar'} <kbd>Enter</kbd>
        </button>
      </div>
    </dialog>
  );
}

/** The local day of this computer, `YYYY-MM-DD`. */
function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
