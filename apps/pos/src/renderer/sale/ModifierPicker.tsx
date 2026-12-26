import { formatCents } from '@pos-saas/money';
import { useRef, useState, type ReactElement } from 'react';

import { selectModifiers, type ModifierGroup, type SaleModifier, type SelectionProblem } from '../../shared/composition';
import type { CatalogProduct } from '../../shared/pos-api';
import { Modal } from '../ui/Modal';
import { MAX_SCAN_KEY_GAP_MS } from './scan-detector';

/** The most options the digit keys reach. */
const MAX_DIGIT_OPTIONS = 9;

interface ModifierPickerProps {
  /** The product with its groups of options. */
  readonly product: CatalogProduct & { readonly modifierGroups: readonly ModifierGroup[] };
  /** Called with the options chosen, in the order of the groups. */
  readonly onConfirm: (modifiers: readonly SaleModifier[]) => void;
  readonly onCancel: () => void;
}

/**
 * Asks which options a product goes with, such as the toppings of a waffle (F4-14, ADR 0152). The digits 1 to 9 turn an
 * option on or off, in the order shown across the groups; Enter adds the product once every group has its minimum, and
 * Esc adds nothing. A burst of keys from the scanner toggles nothing.
 *
 * @param props.product the product with its groups
 * @param props.onConfirm receives the options chosen
 * @param props.onCancel called with Esc
 * @returns the dialog
 */
export function ModifierPicker({ product, onConfirm, onCancel }: ModifierPickerProps): ReactElement {
  const options = product.modifierGroups.flatMap((group) => group.options.map((option) => ({ group, option })));
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const lastKeyAt = useRef<number | null>(null);
  const selection = selectModifiers(product.modifierGroups, chosen);
  const extrasCents = 'modifiers' in selection ? selection.modifiers.reduce((total, modifier) => total + modifier.priceCents, 0) : 0;

  const toggle = (optionId: string): void => {
    setChosen((current) => {
      if (current.includes(optionId)) {
        return current.filter((id) => id !== optionId);
      }
      // A group that takes one option at most swaps it, as a radio button would.
      const group = product.modifierGroups.find((candidate) => candidate.options.some((option) => option.id === optionId));
      if (group?.maxSelections === 1) {
        const siblings = new Set(group.options.map((option) => option.id));
        return [...current.filter((id) => !siblings.has(id)), optionId];
      }
      return [...current, optionId];
    });
  };

  const confirm = (): void => {
    if ('modifiers' in selection) {
      onConfirm(selection.modifiers);
    }
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    const isBurst = lastKeyAt.current !== null && event.timeStamp - lastKeyAt.current <= MAX_SCAN_KEY_GAP_MS;
    lastKeyAt.current = event.timeStamp;
    if (isBurst) {
      return true;
    }
    const digit = Number.parseInt(event.key, 10);
    if (event.key.length === 1 && digit >= 1 && digit <= Math.min(options.length, MAX_DIGIT_OPTIONS)) {
      toggle(options[digit - 1]!.option.id);
      return true;
    }
    if (event.key === 'Enter') {
      confirm();
      return true;
    }
    return false;
  };

  let position = 0;
  return (
    <Modal title={`Extras de ${product.name}`} className="modifier-picker" onClose={onCancel} onKey={handleKey}>
      {product.modifierGroups.map((group) => (
        <fieldset key={group.id} className="modifier-group">
          <legend>
            {group.name} <span className="modifier-rule">{ruleOf(group)}</span>
          </legend>
          <ol className="packaging-choices" role="listbox" aria-multiselectable="true" aria-label={group.name}>
            {group.options.map((option) => {
              position += 1;
              const isChosen = chosen.includes(option.id);
              return (
                <li
                  key={option.id}
                  role="option"
                  aria-selected={isChosen}
                  className={isChosen ? 'packaging-choice modifier-chosen' : 'packaging-choice'}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    toggle(option.id);
                  }}
                >
                  {position <= MAX_DIGIT_OPTIONS && <kbd>{position}</kbd>} {isChosen ? '☑' : '☐'} {option.name}
                  {option.priceCents > 0 && ` · +${formatCents(option.priceCents)}`}
                </li>
              );
            })}
          </ol>
        </fieldset>
      ))}
      <p className="quantity-price" role="status">
        {'problem' in selection ? problemText(selection.problem) : `Extras: +${formatCents(extrasCents)} por pieza`}
      </p>
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Cancelar <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={'problem' in selection} onClick={confirm}>
          Agregar <kbd>Enter</kbd>
        </button>
      </div>
    </Modal>
  );
}

/** «Elige 1», «Hasta 3», «De 1 a 2». */
function ruleOf(group: ModifierGroup): string {
  if (group.minSelections === group.maxSelections) {
    return `Elige ${group.minSelections}`;
  }
  return group.minSelections === 0 ? `Hasta ${group.maxSelections}` : `De ${group.minSelections} a ${group.maxSelections}`;
}

/** What the cashier still has to do before the product can be added. */
function problemText(problem: SelectionProblem): string {
  switch (problem.kind) {
    case 'too_few':
      return `Falta elegir en ${problem.groupName}: mínimo ${problem.minSelections}.`;
    case 'too_many':
      return `${problem.groupName} admite ${problem.maxSelections} como máximo.`;
    default:
      return 'Esa opción ya no existe. Cancela y vuelve a agregar el producto.';
  }
}
