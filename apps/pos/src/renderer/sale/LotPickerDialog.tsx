import type { Unit } from '@pos-saas/money';
import { useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';

import { isExpired, type LotBalance } from '../../shared/traceability';
import { formatQuantity } from './format';

interface LotPickerDialogProps {
  readonly productName: string;
  readonly unit: Unit;
  /** The lots with stock, the first to expire first, as the register suggests them. */
  readonly lots: readonly LotBalance[];
  /** The lot chosen for the line, or null when the register picks it. */
  readonly chosenLotId: string | null;
  /** The day, `YYYY-MM-DD`, to mark the lots already expired. */
  readonly today: string;
  /** Called with the lot, or null to let the register pick by expiry again. */
  readonly onChoose: (lotId: string | null) => void;
  readonly onCancel: () => void;
}

/**
 * Says when a lot expires the way a cashier reads it.
 *
 * @param lot the lot
 * @param today the day
 * @returns a short text in Spanish
 */
export function lotExpiryText(lot: Pick<LotBalance, 'expiresOn'>, today: string): string {
  if (lot.expiresOn === null) {
    return 'sin caducidad';
  }
  return `${isExpired(lot.expiresOn, today) ? 'caducó' : 'caduca'} el ${lot.expiresOn}`;
}

/**
 * Lets the cashier take a line from another lot than the one the register suggests, the first to expire (F4-16, FEFO).
 * A lot already expired can be chosen on purpose, and is marked. Esc keeps the line as it was.
 *
 * @param props.productName the product of the line
 * @param props.unit its unit, to show what is left
 * @param props.lots the lots with stock
 * @param props.chosenLotId the lot chosen so far
 * @param props.today the day
 * @param props.onChoose receives the lot, or null for the suggestion
 * @param props.onCancel goes back to the sale
 * @returns the dialog
 */
export function LotPickerDialog({ productName, unit, lots, chosenLotId, today, onChoose, onCancel }: LotPickerDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
    firstRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return (
    <dialog ref={dialogRef} className="payment lot-picker" aria-labelledby="lot-picker-title" closedby="none">
      <h2 id="lot-picker-title">¿De qué lote sale {productName}?</h2>
      <ul className="lot-picker-options" aria-label="Lotes">
        <li>
          <button type="button" ref={firstRef} className="button" aria-pressed={chosenLotId === null} onClick={() => onChoose(null)}>
            El primero en caducar (sugerido)
          </button>
        </li>
        {lots.map((lot) => (
          <li key={lot.lotId}>
            <button type="button" className="button" aria-pressed={chosenLotId === lot.lotId} onClick={() => onChoose(lot.lotId)}>
              Lote {lot.code} · {lotExpiryText(lot, today)} · quedan {formatQuantity({ milli: lot.quantityMilli, unit })}
            </button>
          </li>
        ))}
      </ul>
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Volver <kbd>Esc</kbd>
        </button>
      </div>
    </dialog>
  );
}
