import { formatCents, type Unit } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { formatFolio, type PurchasingApi, type ReorderGroup, type ReorderReport } from '../../shared/supplier-order';
import { formatQuantity } from '../sale/format';
import { CheckField, Field, Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal } from './order-form';

interface ReorderReportScreenProps {
  readonly api: PurchasingApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to create the drafts. */
  readonly isOwner: boolean;
  /** Opens a draft the screen created. */
  readonly onOpenOrder: (orderId: string) => void;
  readonly onBack: () => void;
}

/**
 * Writes a quantity that may be below zero, which a ledger with sales before the count can have.
 *
 * @param milli thousandths of the unit
 * @param unit the unit of the product
 * @returns text such as "−2 pza"
 */
export function signedQuantity(milli: number, unit: Unit): string {
  const text = formatQuantity({ milli: Math.abs(milli), unit });
  return milli < 0 ? `−${text}` : text;
}

/** The title of a group: the supplier with its terms, or the products that nobody sells yet. */
function groupTitle(group: ReorderGroup): string {
  if (group.supplierName === null) {
    return 'Sin proveedor';
  }
  const terms = [
    group.paymentTermsDays === null || group.paymentTermsDays === 0 ? 'pago al recibir' : `${group.paymentTermsDays} días de crédito`,
    group.leadTimeDays === null ? null : `entrega en ${group.leadTimeDays} días`,
  ].filter((part) => part !== null);
  return `${group.supplierName} · ${terms.join(' · ')}`;
}

/**
 * The reorder report (F2-12, RF-049): every product at or below its reorder point, grouped by the supplier that would bring
 * it for less, with what it sold per day and how long the stock lasts. The owner picks suppliers and turns them into drafts
 * of the orders screen in one step; nothing is sent until each order is reviewed and sent by hand.
 *
 * @param props.api bridge of the purchase order
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onOpenOrder opens a draft
 * @param props.onBack goes back to the orders
 * @returns the screen, to put inside a dialog
 */
export function ReorderReportScreen({ api, isOwner, onOpenOrder, onBack }: ReorderReportScreenProps): ReactElement {
  const [report, setReport] = useState<ReorderReport | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [pin, setPin] = useState('');
  const [created, setCreated] = useState<readonly { readonly orderId: string; readonly label: string }[]>([]);
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => {
    const loaded = await api.reorderReport();
    setReport(loaded);
    setChosen(new Set(loaded.groups.flatMap(({ supplierId, lines }) => (supplierId !== null && lines.some(({ inDraft }) => !inDraft) ? [supplierId] : []))));
  };

  useEffect(() => {
    run(load);
  }, []);

  const toggle = (supplierId: string, checked: boolean): void =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(supplierId);
      } else {
        next.delete(supplierId);
      }
      return next;
    });

  const create = (): void => {
    if (chosen.size === 0) {
      setMessage('Marca al menos un proveedor.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.createSuggestedOrders({ supplierIds: [...chosen], ...(isOwner ? {} : { ownerPin: pin }) });
      if (result.status === 'created') {
        setCreated(result.orders.map(({ orderId, folio, supplierName, added }) => ({ orderId, label: `${formatFolio(folio)} · ${supplierName} · ${added} productos` })));
        setPin('');
        await load();
      } else if (result.status === 'nothing_to_order') {
        setMessage('Lo que está bajo ya está en los borradores de esos proveedores.');
      } else {
        setPin('');
        setMessage(describeRefusal(result));
      }
    });
  };

  useWindowKeys({ F2: create, Escape: onBack }, isBusy);

  return (
    <>
      <h2 id="order-title">Reorden</h2>
      <p>Lo que llegó a su punto de reorden, agrupado con el proveedor que lo da más barato. Marca los proveedores y crea los borradores; después revisas y mandas cada pedido.</p>
      {report !== null && report.groups.length === 0 && <p className="order-empty">Nada está bajo. Los mínimos se ponen en el renglón de un pedido o en «Mínimos y máximos».</p>}
      {report?.groups.map((group) => (
        <section key={group.supplierId ?? 'none'} className="reorder-group" aria-label={group.supplierName ?? 'Sin proveedor'}>
          {group.supplierId === null ? (
            <h3>{groupTitle(group)}</h3>
          ) : (
            <CheckField label={groupTitle(group)} checked={chosen.has(group.supplierId)} onChange={(checked) => toggle(group.supplierId!, checked)} />
          )}
          {group.supplierId === null && <p className="quantity-price">Ponles los códigos de un proveedor para que entren a un pedido.</p>}
          <table className="order-lines" aria-label={`Reorden de ${group.supplierName ?? 'productos sin proveedor'}`}>
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Hay</th>
                <th scope="col">Mínimo</th>
                <th scope="col">Reordenar en</th>
                <th scope="col">Venta diaria</th>
                <th scope="col">Alcanza</th>
                <th scope="col">Pedir</th>
                <th scope="col">Importe</th>
              </tr>
            </thead>
            <tbody>
              {group.lines.map((line) => (
                <tr key={line.productId} className={line.urgent ? 'reorder-urgent' : undefined}>
                  <td>
                    {line.name}
                    {line.urgent ? ' · urgente' : ''}
                    {line.inDraft ? ' · ya en borrador' : ''}
                  </td>
                  <td>{signedQuantity(line.stockMilli, line.unit)}</td>
                  <td>{formatQuantity({ milli: line.minimumMilli, unit: line.unit })}</td>
                  <td>{formatQuantity({ milli: line.reorderPointMilli ?? line.minimumMilli, unit: line.unit })}</td>
                  <td>{line.dailySalesMilli === 0 ? '—' : formatQuantity({ milli: line.dailySalesMilli, unit: line.unit })}</td>
                  <td>{line.daysOfStock === null ? '—' : `${line.daysOfStock} días`}</td>
                  <td>{formatQuantity({ milli: line.suggestedMilli, unit: line.unit })}</td>
                  <td className="order-amount">{line.lineTotalCents === null ? 'sin costo' : formatCents(line.lineTotalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {group.supplierId !== null && <p className="order-amount">Total estimado: {formatCents(group.totalCents)}</p>}
        </section>
      ))}
      {created.length > 0 && (
        <>
          <p className="notice notice-info" role="status">
            Listo. Quedaron estos borradores; ábrelos para revisarlos y mandarlos:
          </p>
          <ul className="cash-actions" aria-label="Borradores creados">
            {created.map(({ orderId, label }) => (
              <li key={orderId}>
                <button type="button" className="button" disabled={isBusy} onClick={() => onOpenOrder(orderId)}>
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {!isOwner && report !== null && report.groups.length > 0 && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy || chosen.size === 0} onClick={create}>
          Crear borradores <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
