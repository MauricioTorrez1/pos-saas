import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { FinishedReceipt, OpenOrderSummary, ReceivingApi, ReceivingDraft, ReceivingDraftSummary } from '../../shared/fast-receiving';
import type { PosApi } from '../../shared/pos-api';
import type { PricingApi } from '../../shared/pricing';
import type { ProductAdminApi } from '../../shared/product-admin';
import { formatReceiptFolio } from '../../shared/purchase-receipt';
import { formatFolio, type Supplier } from '../../shared/supplier-order';
import { formatSaleMoment } from '../sale/format';
import { Message, SelectField, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';
import { ReceivingPanel } from './ReceivingPanel';
import { describeDifference } from './ReceiveOrderScreen';

type View = { readonly kind: 'start' } | { readonly kind: 'panel'; readonly draft: ReceivingDraft } | { readonly kind: 'finished'; readonly receipts: readonly FinishedReceipt[] };

interface ReceivingDialogProps {
  readonly api: ReceivingApi;
  /** The active suppliers, to choose whose goods arrived. */
  readonly listSuppliers: () => Promise<Supplier[]>;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to finish. */
  readonly isOwner: boolean;
  /** To create a product for a code nobody knows. */
  readonly posApi?: PosApi;
  readonly productApi?: ProductAdminApi;
  /** To change the sale price of a line (E1-81). */
  readonly pricingApi?: PricingApi;
  readonly onClose: () => void;
}

/**
 * «Recibir mercancía» (E1-77, ADR 0111): the receipts in progress to resume, and a new one of a supplier against one of its
 * open orders or without an order. The scanning itself is the panel; this dialog only chooses what to receive and shows
 * what finishing recorded.
 *
 * @param props.api bridge of the panel
 * @param props.listSuppliers reads the active suppliers
 * @param props.isOwner whether the person at the register is the owner
 * @param props.posApi bridge of the register, to create a product
 * @param props.productApi bridge of the products, to create a product
 * @param props.pricingApi bridge of the prices, to change the sale price of a line
 * @param props.onClose called when the person closes the dialog
 * @returns the dialog
 */
export function ReceivingDialog({ api, listSuppliers, isOwner, posApi, productApi, pricingApi, onClose }: ReceivingDialogProps): ReactElement {
  const [view, setView] = useState<View>({ kind: 'start' });

  return (
    <ModalDialog titleId="order-title" className="payment-wide receiving-dialog">
      {view.kind === 'panel' ? (
        <ReceivingPanel
          api={api}
          draft={view.draft}
          isOwner={isOwner}
          {...(posApi === undefined ? {} : { posApi })}
          {...(productApi === undefined ? {} : { productApi })}
          {...(pricingApi === undefined ? {} : { pricingApi })}
          onFinished={(receipts) => setView({ kind: 'finished', receipts })}
          onLeave={() => setView({ kind: 'start' })}
        />
      ) : view.kind === 'finished' ? (
        <FinishedView receipts={view.receipts} onAnother={() => setView({ kind: 'start' })} onClose={onClose} />
      ) : (
        <StartView api={api} listSuppliers={listSuppliers} onOpen={(draft) => setView({ kind: 'panel', draft })} onClose={onClose} />
      )}
    </ModalDialog>
  );
}

interface StartViewProps {
  readonly api: ReceivingApi;
  readonly listSuppliers: () => Promise<Supplier[]>;
  readonly onOpen: (draft: ReceivingDraft) => void;
  readonly onClose: () => void;
}

/** The receipts in progress, and the supplier and order of a new one. */
function StartView({ api, listSuppliers, onOpen, onClose }: StartViewProps): ReactElement {
  const [drafts, setDrafts] = useState<readonly ReceivingDraftSummary[]>([]);
  const [suppliers, setSuppliers] = useState<readonly Supplier[] | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [openOrders, setOpenOrders] = useState<readonly OpenOrderSummary[] | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const load = (): void =>
    run(async () => {
      const [loadedDrafts, loadedSuppliers] = await Promise.all([api.listDrafts(), listSuppliers()]);
      setDrafts(loadedDrafts);
      setSuppliers(loadedSuppliers);
    });

  useEffect(load, []);

  const chooseSupplier = (id: string): void => {
    setSupplierId(id);
    setOpenOrders(null);
    if (id === '') {
      return;
    }
    run(async () => setOpenOrders(await api.openOrders(id)));
  };

  const resume = (draftId: string): void =>
    run(async () => {
      const draft = await api.getDraft(draftId);
      if (draft === null) {
        setMessage('Esa recepción ya no existe.');
        load();
        return;
      }
      onOpen(draft);
    });

  const start = (orderId: string | null): void =>
    run(async () => {
      const result = await api.start({ supplierId, orderId });
      if (result.status === 'started') {
        onOpen(result.draft);
      } else {
        setMessage(result.status === 'supplier_not_found' ? 'Ese proveedor ya no está activo.' : 'Ese pedido ya no está abierto para recibir.');
      }
    });

  const discard = (draftId: string): void =>
    run(async () => {
      await api.discardDraft(draftId);
      setDiscarding(null);
      setDrafts(await api.listDrafts());
    });

  useWindowKeys({ Escape: onClose }, isBusy);

  return (
    <>
      <h2 id="order-title">Recibir mercancía</h2>
      <p>Escanea lo que llegó: cada código suma uno. Compara los costos con la factura y termina cuando cuadre.</p>
      {drafts.length > 0 && (
        <section aria-label="Recepciones a medias">
          <h3>Recepciones a medias</h3>
          <ul className="cash-actions">
            {drafts.map((draft) => (
              <li key={draft.id}>
                <button type="button" className="button" disabled={isBusy} onClick={() => resume(draft.id)}>
                  Retomar {draft.supplierName} · {draft.orderFolio === null ? 'sin pedido' : formatFolio(draft.orderFolio)} · {draft.lineCount} productos · {formatSaleMoment(draft.updatedAt)}
                </button>{' '}
                {discarding === draft.id ? (
                  <button type="button" className="button" disabled={isBusy} onClick={() => discard(draft.id)}>
                    Sí, descartar
                  </button>
                ) : (
                  <button type="button" className="button" disabled={isBusy} onClick={() => setDiscarding(draft.id)}>
                    Descartar
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Recepción nueva">
        <h3>Recepción nueva</h3>
        {suppliers !== null && suppliers.length === 0 ? (
          <p>Primero da de alta al proveedor en «Pedido a proveedor».</p>
        ) : (
          <SelectField
            label="Proveedor"
            value={supplierId}
            onChange={chooseSupplier}
            options={[{ value: '', label: 'Elige el proveedor' }, ...(suppliers ?? []).map((supplier) => ({ value: supplier.id, label: supplier.name }))]}
            disabled={suppliers === null}
          />
        )}
        {openOrders !== null && (
          <ul className="cash-actions" aria-label="Pedidos por recibir">
            {openOrders.map((order) => (
              <li key={order.orderId}>
                <button type="button" className="button" disabled={isBusy} onClick={() => start(order.orderId)}>
                  {formatFolio(order.folio)} · {order.lineCount} productos{order.partlyReceived ? ' · recibido en parte' : ''}
                  {order.sentAt === null ? '' : ` · enviado ${formatSaleMoment(order.sentAt)}`}
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="button" disabled={isBusy} onClick={() => start(null)}>
                Sin pedido
              </button>
            </li>
          </ul>
        )}
      </section>
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onClose}>
          Cerrar <kbd>Esc</kbd>
        </button>
      </div>
    </>
  );
}

interface FinishedViewProps {
  readonly receipts: readonly FinishedReceipt[];
  readonly onAnother: () => void;
  readonly onClose: () => void;
}

/** What finishing recorded: each receipt with its order and its differences. */
function FinishedView({ receipts, onAnother, onClose }: FinishedViewProps): ReactElement {
  useWindowKeys({ Escape: onClose, F2: onAnother });
  const differences = receipts.flatMap((receipt) => receipt.differences.map(describeDifference));
  return (
    <>
      <h2 id="order-title">Recepción terminada</h2>
      <div className="notice notice-info" role="status">
        {receipts.map((receipt) => (
          <p key={receipt.folio}>
            {formatReceiptFolio(receipt.folio)} entró al inventario por {formatCents(receipt.totalCents)} antes de IVA, contra {formatFolio(receipt.orderFolio)}
            {receipt.isCreatedOrder ? ' (pedido creado al recibir)' : ''}.
          </p>
        ))}
        {receipts.length === 0 && <p>Todo ya estaba registrado.</p>}
        <p>Lo que se debe quedó en «Cuentas por pagar».</p>
      </div>
      {differences.length > 0 && (
        <ul aria-label="Diferencias">
          {differences.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onClose}>
          Cerrar <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} onClick={onAnother}>
          Otra recepción <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
