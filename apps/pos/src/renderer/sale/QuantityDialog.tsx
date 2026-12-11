import { formatCents, formatUnitPriceE4 } from '@pos-saas/money';
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import { keepNumeric } from '../ui/numeric';

import type { CatalogProduct } from '../../shared/pos-api';
import { formatQuantity, unitLabel } from './format';
import { rememberedEntryMode, rememberEntryMode } from './entry-mode-memory';
import { readAmount, readQuantity, type EntryMode } from './quantity-entry';

interface QuantityDialogProps {
  /** The product being measured, with the price its line is charged at, a special one if the sale has it. */
  readonly product: CatalogProduct;
  /** Called with the quantity in thousandths of the unit, once the cashier says it is right. */
  readonly onConfirm: (quantityMilli: number) => void;
  readonly onCancel: () => void;
  /** The question at the top. Without it, the dialog asks how much of the product to add. */
  readonly title?: string;
  /** What the box starts with, such as the quantity a line already has or the one typed before `*` (E1-72). */
  readonly initialText?: string;
  /** The name of the button that confirms. Without it, «Agregar». */
  readonly confirmLabel?: string;
}

/**
 * Asks how much of a product sold by weight, length, or volume to add, and shows what the line will cost before it is
 * added (RF-012). Enter adds it. A quantity above what a shop sells at once needs F2 instead, so typing 125 kg for 1.25
 * kg, or the Enter that ends a barcode scan, cannot add a wrong line without the cashier noticing (E1-08).
 *
 * F3 switches between typing the quantity and typing the amount the customer asks for, such as $10.00 of oakum: then the
 * dialog shows the quantity that amount buys and what the line costs, which never passes it (E1-64, ADR 0086). It opens
 * the way the product was last added on this register.
 *
 * @param props.product the product being measured
 * @param props.onConfirm receives the quantity in thousandths
 * @param props.onCancel called with Esc
 * @param props.title the question at the top, when it is not how much to add
 * @param props.initialText what the box starts with
 * @param props.confirmLabel the name of the confirming button
 * @returns the dialog
 */
export function QuantityDialog({ product, onConfirm, onCancel, title, initialText = '', confirmLabel = 'Agregar' }: QuantityDialogProps): ReactElement {
  const [text, setText] = useState(initialText);
  // A quantity already typed is a quantity, whatever the product was sold by last time.
  const [mode, setMode] = useState<EntryMode>(() => (initialText === '' ? rememberedEntryMode(product.id) : 'quantity'));
  const [isOpen, setIsOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reading = mode === 'amount' ? readAmount(text, product) : readQuantity(text, product);

  const confirm = (quantityMilli: number): void => {
    rememberEntryMode(product.id, mode);
    onConfirm(quantityMilli);
  };

  /** What was typed means something else in the other mode, so the box starts over. */
  const switchMode = (next: EntryMode): void => {
    setMode(next);
    setText('');
    inputRef.current?.focus();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
    setIsOpen(true);
  }, []);

  // The box takes the keyboard when it appears, and a browser does not focus anything inside a closed dialog.
  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  // On the window, so the keys work wherever the focus ended up. It runs after every render to see what is typed.
  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      } else if (event.key === 'F3') {
        event.preventDefault();
        switchMode(mode === 'amount' ? 'quantity' : 'amount');
      } else if (event.key === 'F2' && reading.status === 'ok') {
        event.preventDefault();
        confirm(reading.quantity.milli);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (reading.status === 'ok' && !reading.needsConfirmation) {
          confirm(reading.quantity.milli);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return (
    <dialog ref={dialogRef} className="payment quantity" aria-labelledby="quantity-title" closedby="none">
      <h2 id="quantity-title">{title ?? `¿Cuánto ${product.name}?`}</h2>
      <p className="quantity-price">
        {formatUnitPriceE4(product.unitPriceE4)} por {unitLabel(product.unit)}
      </p>
      <div className="segmented entry-modes" role="group" aria-label="Capturar por">
        <button type="button" className="segment" tabIndex={-1} aria-pressed={mode === 'quantity'} onClick={() => switchMode('quantity')}>
          Cantidad ({unitLabel(product.unit)})
        </button>
        <button type="button" className="segment" tabIndex={-1} aria-pressed={mode === 'amount'} onClick={() => switchMode('amount')}>
          Importe $
        </button>
        <span className="entry-modes-hint">
          <kbd>F3</kbd> cambia
        </span>
      </div>
      {isOpen && (
        <label className="payment-field">
          <span>{mode === 'amount' ? 'Importe en pesos que pide el cliente' : `Cantidad en ${unitLabel(product.unit)}`}</span>
          <input
            ref={inputRef}
            aria-label={mode === 'amount' ? 'Importe' : 'Cantidad'}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setText(keepNumeric(event.target.value, 'decimal'))}
          />
        </label>
      )}
      {mode === 'amount' && (
        <p className="payment-total">
          <span>Cantidad</span>
          <output aria-label="Cantidad que alcanza">{reading.status === 'ok' ? formatQuantity(reading.quantity) : '—'}</output>
        </p>
      )}
      <p className="payment-total">
        <span>Importe</span>
        <output aria-label="Importe de la línea">{reading.status === 'ok' ? formatCents(reading.amountCents) : '$0.00'}</output>
      </p>
      {reading.status === 'ok' && reading.requestedCents !== undefined && reading.requestedCents !== reading.amountCents && (
        <p className="quantity-price" role="note">
          Se cobra {formatCents(reading.amountCents)} de los {formatCents(reading.requestedCents)} que pidió: es lo más cercano sin pasarse.
        </p>
      )}
      {reading.status === 'invalid' && (
        <p className="notice" role="alert">
          {reading.message}
        </p>
      )}
      {reading.status === 'ok' && reading.needsConfirmation && (
        <p className="notice" role="alert">
          {formatQuantity(reading.quantity)} es mucho para una sola línea. Si es correcto, oprime F2. Si no, corrígelo.
        </p>
      )}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Cancelar <kbd>Esc</kbd>
        </button>
        <button
          type="button"
          className="button button-primary"
          tabIndex={-1}
          disabled={reading.status !== 'ok' || reading.needsConfirmation}
          onClick={() => reading.status === 'ok' && confirm(reading.quantity.milli)}
        >
          {confirmLabel} <kbd>Enter</kbd>
        </button>
      </div>
    </dialog>
  );
}
