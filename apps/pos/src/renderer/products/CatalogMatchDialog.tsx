import type { TaxRate } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import { milliText, type CatalogItem } from '../../shared/supplier-catalog';
import { Modal } from '../ui/Modal';
import { catalogCostWithVatText, listDateText } from './catalog-match';

interface CatalogMatchDialogProps {
  /** The code of the new product that the lists have. */
  readonly code: string;
  /** The items with that code, at least one. */
  readonly items: readonly CatalogItem[];
  /** The VAT the new product has in the form, to show the cost with it. */
  readonly taxRate: TaxRate;
  readonly onLink: (item: CatalogItem) => void;
  readonly onDecline: () => void;
}

/** Says where an item comes from and what it costs, in the words of the owner's request. */
function describeItem(item: CatalogItem, taxRate: TaxRate): string {
  const pack = item.piecesPerUnitMilli === 1000 ? '' : ` (${item.purchaseUnit ?? 'presentación'} de ${milliText(item.piecesPerUnitMilli)})`;
  return `«${item.description}» del catálogo de ${item.supplierName} (lista del ${listDateText(item.listDate)}), costo ${catalogCostWithVatText(item, taxRate)} con IVA${pack}`;
}

/**
 * Asks whether to link a new product to the item of a supplier's list that has its code (E1-66). Enter says yes and Esc
 * says no, like every question of the register. When several lists have the code, the arrows choose one and Enter links
 * it; Esc links none.
 *
 * @param props.code the code that matched
 * @param props.items the items that have it
 * @param props.taxRate the VAT of the new product
 * @param props.onLink called with the item to link
 * @param props.onDecline called when the owner does not want any
 * @returns the dialog
 */
export function CatalogMatchDialog({ code, items, taxRate, onLink, onDecline }: CatalogMatchDialogProps): ReactElement {
  const [chosen, setChosen] = useState(0);
  const isSingle = items.length === 1;
  const link = (): void => {
    const item = items[chosen];
    if (item !== undefined) {
      onLink(item);
    }
  };

  return (
    <Modal
      title={isSingle ? '¿Vincular con el catálogo?' : '¿Vincular con cuál catálogo?'}
      className="confirm"
      onClose={onDecline}
      onKey={(event) => {
        if (event.key === 'Enter') {
          link();
          return true;
        }
        if (!isSingle && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          setChosen((current) => (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
          return true;
        }
        return false;
      }}
    >
      <div className="confirm-body">
        {isSingle && items[0] !== undefined ? (
          <p>
            Este código pertenece a {describeItem(items[0], taxRate)}. ¿Vincularlo?
          </p>
        ) : (
          <>
            <p>El código {code} está en varios catálogos. Elige uno con las flechas, o ninguno.</p>
            <ul className="catalog-matches" aria-label="Catálogos con este código">
              {items.map((item, index) => (
                <li key={item.id}>
                  <label>
                    <input type="radio" name="catalog-match" checked={index === chosen} onChange={() => setChosen(index)} />
                    {describeItem(item, taxRate)}
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        <p>Se llena el costo con el de la lista y el producto queda vinculado al proveedor. El nombre que ya escribiste no cambia.</p>
      </div>
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onDecline}>
          {isSingle ? 'No' : 'No, ninguno'} <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} onClick={link}>
          {isSingle ? 'Sí' : 'Sí, el elegido'} <kbd>Enter</kbd>
        </button>
      </div>
    </Modal>
  );
}
