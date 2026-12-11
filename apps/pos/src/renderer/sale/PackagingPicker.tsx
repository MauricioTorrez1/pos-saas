import { formatUnitPriceE4 } from '@pos-saas/money';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import { describePackaging, packagingAmountCents, type ProductPackaging } from '../../shared/packaging';
import type { CatalogProduct } from '../../shared/pos-api';
import { Modal } from '../ui/Modal';
import { unitLabel } from './format';
import { MAX_SCAN_KEY_GAP_MS } from './scan-detector';

/** The names of the base units as a choice of the picker. */
const BASE_UNIT_CHOICE: Readonly<Record<CatalogProduct['unit'], string>> = {
  piece: 'Pieza',
  meter: 'Metro',
  kilogram: 'Kilo',
  liter: 'Litro',
};

interface PackagingPickerProps {
  /** The product, at the price its line is charged, with its packagings. */
  readonly product: CatalogProduct & { readonly packagings: readonly ProductPackaging[] };
  /** How many the cashier typed before `*` (E1-72), shown so the choice is clear. Null for one. */
  readonly multiplierText: string | null;
  /** Called with the packaging chosen, or null for the base unit. */
  readonly onChoose: (packaging: ProductPackaging | null) => void;
  readonly onCancel: () => void;
}

/**
 * Asks how a product with packagings is sold this time: by the piece, or in one of its packages (E1-71, ADR 0105). The
 * digits choose an option, the arrows and Enter choose the highlighted one, and Esc adds nothing. Scanning the code of a
 * package never opens it: the package is added directly. A burst of keys from the scanner while it is open chooses nothing.
 *
 * @param props.product the product with its packagings
 * @param props.multiplierText the count typed before `*`, if any
 * @param props.onChoose receives the packaging chosen, or null for the base unit
 * @param props.onCancel called with Esc
 * @returns the dialog
 */
export function PackagingPicker({ product, multiplierText, onChoose, onCancel }: PackagingPickerProps): ReactElement {
  const choices: readonly (ProductPackaging | null)[] = [null, ...product.packagings];
  const [highlighted, setHighlighted] = useState(0);
  /** A digit waits a moment before it chooses: if more keys follow at once, it was a scanner, not the cashier. */
  const pendingDigit = useRef<number | undefined>(undefined);
  const lastKeyAt = useRef<number | null>(null);

  useEffect(() => () => window.clearTimeout(pendingDigit.current), []);

  const handleKey = (event: KeyboardEvent): boolean => {
    const isBurst = lastKeyAt.current !== null && event.timeStamp - lastKeyAt.current <= MAX_SCAN_KEY_GAP_MS;
    lastKeyAt.current = event.timeStamp;
    if (isBurst) {
      window.clearTimeout(pendingDigit.current);
      return true;
    }
    const digit = Number.parseInt(event.key, 10);
    if (event.key.length === 1 && digit >= 1 && digit <= choices.length) {
      window.clearTimeout(pendingDigit.current);
      pendingDigit.current = window.setTimeout(() => onChoose(choices[digit - 1]!), MAX_SCAN_KEY_GAP_MS * 2);
      return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      setHighlighted((current) => (current + offset + choices.length) % choices.length);
      return true;
    }
    if (event.key === 'Enter') {
      onChoose(choices[highlighted]!);
      return true;
    }
    return false;
  };

  return (
    <Modal title={`¿Cómo se vende ${product.name}?`} className="packaging-picker" onClose={onCancel} onKey={handleKey}>
      {multiplierText !== null && <p className="quantity-price">Cantidad: {multiplierText}</p>}
      <ol className="packaging-choices" role="listbox" aria-label="Presentaciones">
        {choices.map((choice, index) => (
          <li
            key={choice?.id ?? 'base'}
            role="option"
            aria-selected={index === highlighted}
            className="packaging-choice"
            onMouseDown={(event) => {
              event.preventDefault();
              onChoose(choice);
            }}
          >
            <kbd>{index + 1}</kbd>{' '}
            {choice === null
              ? `${BASE_UNIT_CHOICE[product.unit]} · ${formatUnitPriceE4(product.unitPriceE4)} por ${unitLabel(product.unit)}`
              : describePackaging(choice, unitLabel(product.unit), packagingAmountCents(choice, product.unit, product.unitPriceE4))}
          </li>
        ))}
      </ol>
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Cancelar <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} onClick={() => onChoose(choices[highlighted]!)}>
          Agregar <kbd>Enter</kbd>
        </button>
      </div>
    </Modal>
  );
}
