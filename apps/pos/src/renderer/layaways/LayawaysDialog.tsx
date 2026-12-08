import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  COLLECTED_METHOD_WORDS,
  COLLECTED_METHODS,
  type CollectedMethod,
  type Layaway,
  type LayawayActionResult,
  type LayawayStatus,
  type LayawaysApi,
} from '../../shared/accounts';
import { readTypedCents } from '../checkout/amount-input';
import { describeOwnerRefusal } from '../customers/AccountPanel';
import { CheckField, Field, Message, SelectField, useAction } from '../ui/form-parts';
import { Modal } from '../ui/Modal';

const STATUS_WORDS: Readonly<Record<LayawayStatus, string>> = {
  open: 'Vigente',
  expired: 'Vencido',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
};
const METHOD_OPTIONS = COLLECTED_METHODS.map((value) => ({ value, label: COLLECTED_METHOD_WORDS[value] }));

type Action = 'none' | 'pay' | 'cancel' | 'extend';

/**
 * Says why a layaway action did not happen.
 *
 * @param result the answer of the register
 * @returns the message, or null when it was done
 */
export function describeLayawayResult(result: LayawayActionResult): string | null {
  switch (result.status) {
    case 'done':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Ese apartado ya no existe.';
    case 'cash_closed':
      return 'Abre la caja para mover dinero de un apartado.';
    default:
      return describeOwnerRefusal(result);
  }
}

/** The day as the person reads it, from YYYY-MM-DD, without moving it across time zones. */
function dayLabel(isoDay: string): string {
  const [year, month, day] = isoDay.split('-');
  return `${day ?? ''}/${month ?? ''}/${year ?? ''}`;
}

interface LayawaysDialogProps {
  readonly api: LayawaysApi;
  readonly isOwner: boolean;
  readonly onClose: () => void;
  /** Called after money moved or goods left, so the cash summary refreshes. */
  readonly onChanged?: () => void;
}

/**
 * The layaways of the store (F2-08): what each customer set aside, what they paid and what is left. From here the cashier
 * takes a payment and hands over the goods once it is paid in full; the owner cancels one, deciding what the store keeps,
 * or gives it more days.
 *
 * @param props.api the bridge of the layaways
 * @param props.isOwner whether the person signed in is an owner; anyone else types the PIN of an owner
 * @param props.onClose closes the dialog
 * @param props.onChanged called after money moved or goods left
 * @returns the dialog
 */
export function LayawaysDialog({ api, isOwner, onClose, onChanged }: LayawaysDialogProps): ReactElement {
  const [layaways, setLayaways] = useState<readonly Layaway[]>([]);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState<Action>('none');
  const [amountText, setAmountText] = useState('');
  const [method, setMethod] = useState<CollectedMethod>('cash');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [retainedText, setRetainedText] = useState('0');
  const [expiresOn, setExpiresOn] = useState('');
  const [pin, setPin] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => {
    let isCurrent = true;
    api
      .list(includeClosed)
      .then((found) => isCurrent && setLayaways(found))
      .catch(() => isCurrent && setLayaways([]));
    return () => {
      isCurrent = false;
    };
  }, [api, includeClosed]);

  const selected = layaways.find((layaway) => layaway.id === selectedId) ?? null;

  const finish = async (result: LayawayActionResult, done: (layaway: Layaway) => string): Promise<void> => {
    const problem = describeLayawayResult(result);
    if (problem !== null || result.status !== 'done') {
      setMessage(problem);
      return;
    }
    setNotice(done(result.layaway));
    setAction('none');
    setPin('');
    setAmountText('');
    setReference('');
    setLayaways(await api.list(includeClosed));
    onChanged?.();
  };

  const pay = (layaway: Layaway): void =>
    run(async () => {
      const amountCents = readTypedCents(amountText);
      if (amountCents === null || amountCents === 0) {
        setMessage('Escribe el importe del abono, por ejemplo 200 o 200.50.');
        return;
      }
      const result = await api.pay({ layawayId: layaway.id, amountCents, method, reference: method === 'cash' ? null : reference });
      await finish(result, (after) => `Abono registrado. Falta ${formatCents(after.balanceCents)}.`);
    });

  const deliver = (layaway: Layaway): void =>
    run(async () => {
      await finish(await api.deliver(layaway.id), (after) => `Apartado ${after.folio} entregado con la venta ${after.saleFolio ?? ''}.`.trim());
    });

  const cancel = (layaway: Layaway): void =>
    run(async () => {
      const retainedCents = readTypedCents(retainedText);
      if (retainedCents === null) {
        setMessage('Escribe cuánto se queda la tienda, o 0.');
        return;
      }
      const result = await api.cancel({ layawayId: layaway.id, reason, retainedCents, ...(isOwner ? {} : { ownerPin: pin }) });
      await finish(result, () => `Apartado cancelado. Regresa ${formatCents(layaway.paidCents - retainedCents)} en efectivo.`);
    });

  const extend = (layaway: Layaway): void =>
    run(async () => {
      const result = await api.extend({ layawayId: layaway.id, expiresOn, ...(isOwner ? {} : { ownerPin: pin }) });
      await finish(result, (after) => `Ahora vence el ${dayLabel(after.expiresOn)}.`);
    });

  return (
    <Modal title="Apartados" className="customers" onClose={selected === null ? onClose : () => setSelectedId(null)}>
      {selected === null ? (
        <section aria-label="Lista de apartados">
          <CheckField label="Ver también los entregados y cancelados" checked={includeClosed} onChange={setIncludeClosed} />
          {layaways.length === 0 ? (
            <p className="empty">No hay apartados.</p>
          ) : (
            <table className="customer-history" aria-label="Apartados">
              <thead>
                <tr>
                  <th>Folio</th>
                  <th>Cliente</th>
                  <th>Total</th>
                  <th>Falta</th>
                  <th>Vence</th>
                  <th>Estado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {layaways.map((layaway) => (
                  <tr key={layaway.id}>
                    <td>{layaway.folio}</td>
                    <td>{layaway.customerName}</td>
                    <td>{formatCents(layaway.totalCents)}</td>
                    <td>{formatCents(layaway.balanceCents)}</td>
                    <td>{dayLabel(layaway.expiresOn)}</td>
                    <td>{STATUS_WORDS[layaway.status]}</td>
                    <td>
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          setSelectedId(layaway.id);
                          setAction('none');
                          setNotice(null);
                          setMessage(null);
                        }}
                      >
                        Abrir {layaway.folio}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {notice !== null && (
            <p className="notice notice-info" role="status">
              {notice}
            </p>
          )}
          <div className="order-actions">
            <button type="button" className="button" onClick={onClose}>
              Cerrar <kbd>Esc</kbd>
            </button>
          </div>
        </section>
      ) : (
        <section aria-label={`Apartado ${selected.folio}`}>
          <dl className="customer-detail">
            <dt>Cliente</dt>
            <dd>{selected.customerName}</dd>
            <dt>Estado</dt>
            <dd>{STATUS_WORDS[selected.status]}</dd>
            <dt>Total</dt>
            <dd>{formatCents(selected.totalCents)}</dd>
            <dt>Pagado</dt>
            <dd>{formatCents(selected.paidCents)}</dd>
            <dt>Falta</dt>
            <dd>
              <strong>{formatCents(selected.balanceCents)}</strong>
            </dd>
            <dt>Vence</dt>
            <dd>{dayLabel(selected.expiresOn)}</dd>
          </dl>
          <ul aria-label="Productos apartados">
            {selected.lines.map((line) => (
              <li key={line.productId}>
                {line.productName} · {formatCents(line.totalCents)}
              </li>
            ))}
          </ul>
          <ul aria-label="Pagos del apartado">
            {selected.movements.map((movement) => (
              <li key={movement.id}>
                {new Date(movement.recordedAt).toLocaleDateString('es-MX')} · {movement.kind === 'payment' ? 'Abono' : 'Reembolso'} ·{' '}
                {COLLECTED_METHOD_WORDS[movement.method]} · {formatCents(movement.amountCents)}
              </li>
            ))}
          </ul>
          {action === 'pay' && (
            <section className="quote-cancel" aria-label="Abonar al apartado">
              <Field label="Importe del abono" numeric="decimal" value={amountText} onChange={setAmountText} autoFocus maxLength={12} />
              <SelectField label="Forma de pago" value={method} onChange={setMethod} options={METHOD_OPTIONS} />
              {method !== 'cash' && (
                <Field label={method === 'transfer' ? 'Referencia de la transferencia' : 'Folio de la terminal'} value={reference} onChange={setReference} maxLength={60} />
              )}
              <button type="button" className="button button-primary" disabled={isBusy} onClick={() => pay(selected)}>
                Registrar abono
              </button>
            </section>
          )}
          {action === 'cancel' && (
            <section className="quote-cancel" aria-label="Cancelar apartado">
              <Field label="Motivo" value={reason} onChange={setReason} autoFocus maxLength={300} />
              <Field label="Se queda la tienda" numeric="decimal" value={retainedText} onChange={setRetainedText} maxLength={12} hint="Lo demás se regresa en efectivo" />
              {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} />}
              <button type="button" className="button button-danger" disabled={isBusy} onClick={() => cancel(selected)}>
                Cancelar el apartado
              </button>
            </section>
          )}
          {action === 'extend' && (
            <section className="quote-cancel" aria-label="Extender apartado">
              <Field label="Nueva fecha de vencimiento" value={expiresOn} onChange={setExpiresOn} autoFocus maxLength={10} hint="Como 2027-01-31" />
              {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} />}
              <button type="button" className="button button-primary" disabled={isBusy || expiresOn === ''} onClick={() => extend(selected)}>
                Extender
              </button>
            </section>
          )}
          {notice !== null && (
            <p className="notice notice-info" role="status">
              {notice}
            </p>
          )}
          <Message text={message} />
          <div className="order-actions">
            <button type="button" className="button" onClick={() => setSelectedId(null)}>
              Volver
            </button>
            {(selected.status === 'open' || selected.status === 'expired') && (
              <>
                <button type="button" className="button" onClick={() => setAction('extend')}>
                  Extender plazo
                </button>
                <button type="button" className="button" onClick={() => setAction('cancel')}>
                  Cancelar apartado
                </button>
                {selected.balanceCents > 0 ? (
                  <button type="button" className="button button-primary" onClick={() => setAction('pay')}>
                    Abonar
                  </button>
                ) : (
                  <button type="button" className="button button-primary" disabled={isBusy} onClick={() => deliver(selected)}>
                    Entregar mercancía
                  </button>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </Modal>
  );
}
