import type { ReactElement } from 'react';

import type { ProductPanelDetail } from '../../shared/product-admin';
import { formatQuantity } from '../sale/format';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { keepNumeric } from '../ui/numeric';

interface RetireMissingCostDialogProps {
  readonly detail: ProductPanelDetail;
  /** The owner needs no PIN, and a cashier types the one of an owner here. */
  readonly isOwner: boolean;
  readonly pin: string;
  readonly onPinChange: (pin: string) => void;
  /** Why the last try wrote nothing, shown inside the question so the person sees it. */
  readonly problem: string | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Asks before giving up a product from the review of the costs. It says in plain words what happens: the product leaves
 * the sale, its codes become free, nothing is erased and it comes back from «Dados de baja» (F6 of the product panel).
 * When it still has stock, it says how much, because that stock stays in the ledger. Enter goes ahead and Esc gives up.
 *
 * @param props.detail the product to give up
 * @param props.isOwner whether the person at the register is the owner
 * @param props.pin the PIN of the owner typed so far
 * @param props.onPinChange called when the PIN changes
 * @param props.problem why the last try wrote nothing, if it did not
 * @param props.onConfirm called when the person goes ahead
 * @param props.onCancel called when the person gives up
 * @returns the dialog
 */
export function RetireMissingCostDialog({ detail, isOwner, pin, onPinChange, problem, onConfirm, onCancel }: RetireMissingCostDialogProps): ReactElement {
  const hasStock = detail.stockMilli !== 0;
  const stock = `${detail.stockMilli < 0 ? '−' : ''}${formatQuantity({ milli: Math.abs(detail.stockMilli), unit: detail.unit })}`;
  return (
    <ConfirmDialog title={`¿Eliminar ${detail.name}?`} confirmLabel="Sí, eliminar" isDangerous onConfirm={onConfirm} onCancel={onCancel}>
      <p>
        Se da de baja: deja de salir en la venta y en las búsquedas, y sus códigos quedan libres para otro producto. No se borra nada: sus ventas,
        su existencia y su historial se conservan, y puedes reactivarlo cuando quieras desde «Dados de baja» (F6 en el panel de productos).
      </p>
      {hasStock && (
        <p className="notice notice-info" role="note">
          Todavía tiene <strong>{stock}</strong> en existencia. Esa existencia se queda registrada; si ya no está en la tienda, ajústala desde el panel del producto (F9).
        </p>
      )}
      {!isOwner && (
        <label className="payment-field">
          <span>PIN del dueño</span>
          <input
            aria-label="PIN del dueño para eliminar"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            maxLength={8}
            value={pin}
            onChange={(event) => onPinChange(keepNumeric(event.target.value, 'integer'))}
          />
          <small>Eliminar un producto lo autoriza el dueño.</small>
        </label>
      )}
      {problem !== null && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </ConfirmDialog>
  );
}
