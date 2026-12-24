import { formatCents } from '@pos-saas/money';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import type { OrderReviewApi } from '../../shared/order-review';
import type { SupplierCatalogApi } from '../../shared/supplier-catalog';
import { formatFolio, type PurchaseOrderSummary, type PurchasingApi, type Supplier } from '../../shared/supplier-order';
import { formatSaleMoment } from '../sale/format';
import { Message } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';
import { CycleCountScreen } from './CycleCountScreen';
import { LevelsScreen } from './LevelsScreen';
import { OrderEditor } from './OrderEditor';
import { OrderReviewSettings } from './OrderReviewSettings';
import { PayablesScreen } from './PayablesScreen';
import { ReceiveOrderScreen } from './ReceiveOrderScreen';
import { ReorderReportScreen } from './ReorderReportScreen';
import { SupplierManager } from './SupplierManager';

const LOAD_FAILED = 'No se pudo leer la lista de pedidos. Cierra y vuelve a abrir; si sigue fallando, reinicia la caja.';

/** The state of an order in the list, with how far a sent one arrived (F2-13). */
function orderStateLabel(order: PurchaseOrderSummary): string {
  if (order.status === 'draft') {
    return 'Borrador';
  }
  return order.receivedState === 'complete' ? 'Recibido' : order.receivedState === 'partial' ? 'Recibido en parte' : 'Enviado';
}

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'order'; readonly orderId: string | null }
  | { readonly kind: 'suppliers' }
  | { readonly kind: 'reorder' }
  | { readonly kind: 'payables' }
  | { readonly kind: 'count' }
  | { readonly kind: 'levels' }
  | { readonly kind: 'review_days' }
  | { readonly kind: 'receive'; readonly orderId: string };

interface SupplierOrderDialogProps {
  readonly api: PurchasingApi;
  /** The price lists of the suppliers; the owner reaches them from the suppliers. */
  readonly catalogApi?: SupplierCatalogApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to save, send or export. */
  readonly isOwner: boolean;
  /** The order-day review (E1-70). Without it, the orders offer no «Día de pedido». */
  readonly reviewApi?: OrderReviewApi;
  /** Opens the order-day review now. */
  readonly onStartReview?: () => void;
  /** A draft to open at once, such as one the review filled. */
  readonly initialOrderId?: string;
  readonly onClose: () => void;
}

/**
 * The orders to suppliers (E1-44): the drafts and the sent ones, the way to start a new order, and the suppliers. It opens
 * from the sale screen and from the administration. An order is a document of the register: it never changes the stock, and
 * it works with no internet.
 *
 * @param props.api bridge of the purchase order
 * @param props.catalogApi bridge of the supplier price lists, when the register offers it
 * @param props.isOwner whether the person at the register is the owner
 * @param props.reviewApi bridge of the order-day review, when the register offers it
 * @param props.onStartReview opens the order-day review
 * @param props.initialOrderId a draft to open at once
 * @param props.onClose called when the person closes the dialog
 * @returns the dialog
 */
export function SupplierOrderDialog({ api, catalogApi, isOwner, reviewApi, onStartReview, initialOrderId, onClose }: SupplierOrderDialogProps): ReactElement {
  const [view, setView] = useState<View>(initialOrderId === undefined ? { kind: 'list' } : { kind: 'order', orderId: initialOrderId });
  const [orders, setOrders] = useState<readonly PurchaseOrderSummary[] | null>(null);
  const [suppliers, setSuppliers] = useState<readonly Supplier[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const latestLoad = useRef(0);

  // Reading the list is not an action: the keys of the list (F3 to F8, Esc) work while it is read, and only F2 waits for
  // the suppliers. A pause here dropped a key pressed as soon as the title showed, and nothing happened for the cashier.
  const load = (): void => {
    const thisLoad = latestLoad.current + 1;
    latestLoad.current = thisLoad;
    setMessage(null);
    Promise.all([api.listOrders(), api.listSuppliers(false)])
      .then(([loadedOrders, loadedSuppliers]) => {
        if (latestLoad.current === thisLoad) {
          setOrders(loadedOrders);
          setSuppliers(loadedSuppliers);
        }
      })
      .catch(() => {
        if (latestLoad.current === thisLoad) {
          setMessage(LOAD_FAILED);
        }
      });
  };

  useEffect(load, []);

  const backToList = (): void => {
    setView({ kind: 'list' });
    load();
  };

  useWindowKeys(
    view.kind === 'list'
      ? {
          F2: suppliers === null ? undefined : () => setView({ kind: 'order', orderId: null }),
          F3: () => setView({ kind: 'suppliers' }),
          F4: () => setView({ kind: 'reorder' }),
          F5: () => setView({ kind: 'payables' }),
          F6: () => setView({ kind: 'count' }),
          F7: () => setView({ kind: 'levels' }),
          F8: reviewApi === undefined ? undefined : () => setView({ kind: 'review_days' }),
          Escape: onClose,
        }
      : {},
  );

  return (
    <ModalDialog titleId="order-title" className="cash order-dialog">
      {view.kind === 'order' && suppliers !== null ? (
        <OrderEditor
          api={api}
          isOwner={isOwner}
          suppliers={suppliers}
          orderId={view.orderId}
          onManageSuppliers={() => setView({ kind: 'suppliers' })}
          onReceive={(receiveId) => setView({ kind: 'receive', orderId: receiveId })}
          onBack={backToList}
        />
      ) : view.kind === 'receive' ? (
        <ReceiveOrderScreen api={api} isOwner={isOwner} orderId={view.orderId} onBack={() => setView({ kind: 'order', orderId: view.orderId })} />
      ) : view.kind === 'count' ? (
        <CycleCountScreen api={api} isOwner={isOwner} onBack={backToList} />
      ) : view.kind === 'review_days' && reviewApi !== undefined && suppliers !== null ? (
        <OrderReviewSettings api={reviewApi} suppliers={suppliers} isOwner={isOwner} {...(onStartReview === undefined ? {} : { onStartReview })} onBack={backToList} />
      ) : view.kind === 'levels' ? (
        <LevelsScreen api={api} isOwner={isOwner} onBack={backToList} />
      ) : view.kind === 'payables' ? (
        <PayablesScreen api={api} isOwner={isOwner} onBack={backToList} />
      ) : view.kind === 'reorder' ? (
        <ReorderReportScreen api={api} isOwner={isOwner} onOpenOrder={(orderId) => setView({ kind: 'order', orderId })} onBack={backToList} />
      ) : view.kind === 'suppliers' ? (
        <SupplierManager api={api} {...(catalogApi === undefined ? {} : { catalogApi })} isOwner={isOwner} onChanged={() => void api.listSuppliers(false).then(setSuppliers)} onBack={backToList} />
      ) : (
        <>
          <h2 id="order-title">Pedido al proveedor</h2>
          <p>Arma el pedido, guárdalo como borrador y sácalo en Excel o PDF para mandarlo por correo o WhatsApp. No mueve tu inventario: lo que llegue se registra al recibirlo.</p>
          <Message text={message} />
          {orders !== null && orders.length === 0 && <p className="order-empty">Todavía no has hecho ningún pedido.</p>}
          {orders !== null && orders.length > 0 && (
            <table className="order-lines" aria-label="Pedidos">
              <thead>
                <tr>
                  <th scope="col">Folio</th>
                  <th scope="col">Proveedor</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Renglones</th>
                  <th scope="col">Total estimado</th>
                  <th scope="col">Actualizado</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <button type="button" className="button" onClick={() => setView({ kind: 'order', orderId: order.id })}>
                        {formatFolio(order.folio)}
                      </button>
                    </td>
                    <td>{order.supplierName}</td>
                    <td>{orderStateLabel(order)}</td>
                    <td>{order.lineCount}</td>
                    <td className="order-amount">{formatCents(order.totalCents)}</td>
                    <td>{formatSaleMoment(order.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="payment-actions">
            <button type="button" className="button" tabIndex={-1} onClick={onClose}>
              Cerrar <kbd>Esc</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'suppliers' })}>
              Proveedores <kbd>F3</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'reorder' })}>
              Reorden <kbd>F4</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'payables' })}>
              Por pagar <kbd>F5</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'count' })}>
              Conteo cíclico <kbd>F6</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'levels' })}>
              Mínimos y máximos <kbd>F7</kbd>
            </button>
            {reviewApi !== undefined && (
              <button type="button" className="button" tabIndex={-1} onClick={() => setView({ kind: 'review_days' })}>
                Día de pedido <kbd>F8</kbd>
              </button>
            )}
            <button type="button" className="button button-primary" tabIndex={-1} disabled={suppliers === null} onClick={() => setView({ kind: 'order', orderId: null })}>
              Pedido nuevo <kbd>F2</kbd>
            </button>
          </div>
        </>
      )}
    </ModalDialog>
  );
}
