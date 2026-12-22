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
  /**
   * Whether the base unit is a choice: false when a barcode shared by packagings only was scanned (E1-85). Defaults to true.
   */
  readonly includesBase?: boolean;
  /** Whether the choices are the presentations that share the scanned code, which asks «¿Kilo o pieza?» (E1-85). */
  readonly isSharedCode?: boolean;
  /** Called with the packaging chosen, or null for the base unit. */
  readonly onChoose: (packaging: ProductPackaging | null) => void;
  readonly onCancel: () => void;
}

/**
 * Asks how a product with packagings is sold this time: by the piece, or in one of its packages (E1-71, ADR 0106). The
 * digits choose an option, the arrows and Enter choose the highlighted one, and Esc adds nothing. Scanning the code of a
 * package never opens it: the package is added directly. A burst of keys from the scanner while it is open chooses nothing.
 *
 * @param props.product the product with its packagings
 * @param props.multiplierText the count typed before `*`, if any
 * @param props.onChoose receives the packaging chosen, or null for the base unit
 * @param props.onCancel called with Esc
 * @returns the dialog
 */
export function PackagingPicker({ product, multiplierText, includesBase = true, isSharedCode = false, onChoose, onCancel }: PackagingPickerProps): ReactElement {
  const choices: readonly (ProductPackaging | null)[] = includesBase ? [null, ...product.packagings] : product.packagings;
  const choiceName = (choice: ProductPackaging | null): string => (choice === null ? BASE_UNIT_CHOICE[product.unit] : choice.name);
  const title = isSharedCode ? sharedCodeQuestion(choices.map(choiceName)) : `¿Cómo se vende ${product.name}?`;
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
    <Modal title={title} className="packaging-picker" onClose={onCancel} onKey={handleKey}>
      {isSharedCode && <p className="quantity-price">{product.name}</p>}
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

/**
 * Words the question of a shared code with the names of the choices, the first one as it is and the rest in lower case:
 * «¿Kilo o pieza?», «¿Pieza, caja o bolsa?».
 *
 * @param names the names of the choices, in the order they are shown
 * @returns the question
 */
export function sharedCodeQuestion(names: readonly string[]): string {
  const [first = '', ...rest] = names;
  const others = rest.map((name) => name.toLocaleLowerCase('es-MX'));
  const last = others.pop();
  return last === undefined ? `¿${first}?` : `¿${[first, ...others].join(', ')} o ${last}?`;
}
