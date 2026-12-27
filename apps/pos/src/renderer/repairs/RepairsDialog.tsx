import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { UserSummary } from '../../shared/auth';
import type { PosApi } from '../../shared/pos-api';
import type { RepairPhotosApi } from '../../shared/repair-photos';
import type { SerialTrace, TraceabilityApi } from '../../shared/traceability';
import { localDay } from '../../shared/quotes';
import {
  FINAL_REPAIR_STATUSES,
  REPAIR_ACTION_LABELS,
  REPAIR_STATUS_LABELS,
  REPAIR_TRANSITIONS,
  warrantyState,
  type ChangeRepairStatusResult,
  type RepairDelivery,
  type RepairFilter,
  type RepairPaymentMethod,
  type RepairOrder,
  type RepairsApi,
  type RepairStatus,
  type RepairSummary,
} from '../../shared/repairs';
import { readTypedCents } from '../checkout/amount-input';
import { formatSaleMoment } from '../sale/format';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { Modal } from '../ui/Modal';
import { RepairDeliveryForm, type DeliveryOutcome } from './RepairDeliveryForm';
import { RepairPartsPanel } from './RepairPartsPanel';
import { RepairPhotosPanel } from './RepairPhotosPanel';
import { RepairWarrantyClaim } from './RepairWarrantyClaim';
import { formatWarrantyDay } from './warranty-day';

type View = { readonly kind: 'list' } | { readonly kind: 'new' } | { readonly kind: 'detail'; readonly orderId: string };

const FILTER_OPTIONS: readonly { readonly value: RepairFilter; readonly label: string }[] = [
  { value: 'open', label: 'En taller' },
  { value: 'all', label: 'Todas' },
];

interface RepairsDialogProps {
  readonly repairsApi: RepairsApi;
  /** The catalog, to find the spare parts (F2-22). */
  readonly posApi: Pick<PosApi, 'findProductByCode' | 'searchProducts'>;
  readonly user: UserSummary;
  readonly onClose: () => void;
  /** Finds where a serial was bought and sold, for the warranty (F4-17). Without it, the reception does not look. */
  readonly traceSerial?: TraceabilityApi['traceSerial'];
  /** The photos of the orders (F2-18). Without it, an order shows no photos. */
  readonly photosApi?: RepairPhotosApi;
}

/**
 * The panel of the repair orders (F2-17, F2-19): the list with its search by folio, name or phone, the reception of a
 * device, and an order with its history, the changes of state it allows, its spare parts (F2-22), its delivery with the
 * charge in cash, by card or by transfer and the warranty (F2-23, F2-23b), the claim of its warranty (F2-25), and its receipt.
 *
 * @param props.repairsApi the bridge of the repairs
 * @param props.posApi the catalog, to find the spare parts
 * @param props.user who is signed in, to know when cancelling needs the PIN of an owner
 * @param props.onClose closes the panel
 * @returns the dialog
 */
export function RepairsDialog({ repairsApi, posApi, user, onClose, traceSerial, photosApi }: RepairsDialogProps): ReactElement {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [info, setInfo] = useState<string | null>(null);
  // While the balance is charged, Esc belongs to the payment form, which goes back to the total.
  const [isCharging, setIsCharging] = useState(false);
  const goTo = (next: View, text: string | null = null): void => {
    setInfo(text);
    setView(next);
  };

  return (
    <Modal
      title="Reparaciones"
      className="repairs"
      onKey={(event) => isCharging && event.key === 'Escape'}
      onClose={view.kind === 'list' ? onClose : () => goTo({ kind: 'list' })}
    >
      {info !== null && (
        <p className="notice notice-info" role="status">
          {info}
        </p>
      )}
      {view.kind === 'list' && <RepairList repairsApi={repairsApi} onNew={() => goTo({ kind: 'new' })} onOpen={(orderId) => goTo({ kind: 'detail', orderId })} />}
      {view.kind === 'new' && (
        <RepairReception
          repairsApi={repairsApi}
          {...(traceSerial === undefined ? {} : { traceSerial })}
          onCreated={(order, printed) => goTo({ kind: 'detail', orderId: order.id }, `Orden ${order.folio} recibida.${printed ? ' Se imprimió el comprobante.' : ''}`)}
          onCancel={() => goTo({ kind: 'list' })}
        />
      )}
      {view.kind === 'detail' && (
        <RepairDetail
          key={view.orderId}
          repairsApi={repairsApi}
          posApi={posApi}
          {...(photosApi === undefined ? {} : { photosApi })}
          orderId={view.orderId}
          user={user}
          onBack={() => goTo({ kind: 'list' })}
          onOpen={(orderId, text) => goTo({ kind: 'detail', orderId }, text)}
          onInfo={setInfo}
          onChargingChange={setIsCharging}
        />
      )}
    </Modal>
  );
}

interface RepairListProps {
  readonly repairsApi: Pick<RepairsApi, 'list'>;
  readonly onNew: () => void;
  readonly onOpen: (orderId: string) => void;
}

function RepairList({ repairsApi, onNew, onOpen }: RepairListProps): ReactElement {
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<RepairFilter>('open');
  const [orders, setOrders] = useState<RepairSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    repairsApi.list({ text, filter }).then(
      (found) => {
        if (isCurrent) {
          setOrders(found);
          setFailed(false);
        }
      },
      () => setFailed(true),
    );
    return () => {
      isCurrent = false;
    };
  }, [repairsApi, text, filter]);

  return (
    <section className="quote-list" aria-label="Lista de reparaciones">
      <div className="quote-toolbar">
        <Field label="Buscar por folio, número, cliente, teléfono o equipo" value={text} onChange={setText} autoFocus maxLength={100} />
        <SelectField label="Mostrar" value={filter} onChange={setFilter} options={FILTER_OPTIONS} />
        <button type="button" className="button button-primary" onClick={onNew}>
          Recibir equipo
        </button>
      </div>
      <Message text={failed ? 'No se pudieron leer las reparaciones. Intenta de nuevo.' : null} />
      {orders !== null && orders.length === 0 && <p className="empty-state">{text === '' ? 'No hay equipos en el taller.' : 'Ninguna orden coincide con la búsqueda.'}</p>}
      {orders !== null && orders.length > 0 && (
        <table className="order-lines quote-table">
          <thead>
            <tr>
              <th scope="col">Folio</th>
              <th scope="col">Cliente</th>
              <th scope="col">Equipo</th>
              <th scope="col">Recibido</th>
              <th scope="col">Estado</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.id}>
                <td>
                  <button type="button" className="link-button" onClick={() => onOpen(order.id)}>
                    {order.folio}
                  </button>
                </td>
                <td>
                  {order.customerName} · {order.customerPhone}
                </td>
                <td>{order.device}</td>
                <td>{formatSaleMoment(order.receivedAt)}</td>
                <td>
                  <span className="badge" data-tone={order.status}>
                    {REPAIR_STATUS_LABELS[order.status]}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

interface ReceptionForm {
  customerName: string;
  customerPhone: string;
  device: string;
  serialNumber: string;
  accessories: string;
  reportedFault: string;
  condition: string;
  estimate: string;
  deposit: string;
}

const EMPTY_FORM: ReceptionForm = { customerName: '', customerPhone: '', device: '', serialNumber: '', accessories: '', reportedFault: '', condition: '', estimate: '', deposit: '' };

interface RepairReceptionProps {
  readonly repairsApi: Pick<RepairsApi, 'create' | 'print'>;
  readonly onCreated: (order: RepairOrder, printed: boolean) => void;
  readonly onCancel: () => void;
  readonly traceSerial?: TraceabilityApi['traceSerial'];
}

/**
 * Says where a serial came from and where it went, so the counter knows whether the tool was sold here and when (F4-17).
 *
 * @param trace the history of the serial
 * @returns a sentence in Spanish
 */
export function describeSerialTrace(trace: SerialTrace): string {
  const day = (instant: string): string => instant.slice(0, 10);
  const parts = [`Serie de ${trace.productName}.`];
  const received = trace.events.find((event) => event.kind === 'receipt' || event.kind === 'registration');
  if (received !== undefined) {
    parts.push(`Entró a la tienda el ${day(received.occurredAt)}.`);
  }
  const sold = [...trace.events].reverse().find((event) => event.kind === 'sale');
  if (sold !== undefined) {
    parts.push(`Se vendió el ${day(sold.occurredAt)}${sold.saleFolio === null ? '' : ` en la venta ${sold.saleFolio}`}.`);
  }
  if (trace.inStock) {
    parts.push('Hoy está en la tienda.');
  }
  return parts.join(' ');
}

function RepairReception({ repairsApi, onCreated, onCancel, traceSerial }: RepairReceptionProps): ReactElement {
  const [form, setForm] = useState<ReceptionForm>(EMPTY_FORM);
  const [serialTrace, setSerialTrace] = useState<SerialTrace | null>(null);
  // The serial is looked up a moment after the last key, so a scan reads it once.
  useEffect(() => {
    const serial = form.serialNumber.trim();
    if (traceSerial === undefined || serial.length < 3) {
      setSerialTrace(null);
      return;
    }
    let isCurrent = true;
    const timer = setTimeout(() => {
      traceSerial(serial).then(
        (trace) => isCurrent && setSerialTrace(trace),
        () => isCurrent && setSerialTrace(null),
      );
    }, 300);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [form.serialNumber, traceSerial]);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const { isBusy, message, setMessage, run } = useAction();
  const set = (field: keyof ReceptionForm) => (value: string) => setForm((current) => ({ ...current, [field]: value }));
  const optional = (value: string): string | null => (value.trim() === '' ? null : value);

  const save = (): void =>
    run(async () => {
      const estimateCents = form.estimate.trim() === '' ? null : readTypedCents(form.estimate);
      const depositCents = readTypedCents(form.deposit);
      if ((form.estimate.trim() !== '' && estimateCents === null) || depositCents === null) {
        setMessage('Escribe el presupuesto y el anticipo como importes, por ejemplo 350 o 350.50.');
        return;
      }
      const result = await repairsApi.create({
        idempotencyKey,
        customerId: null,
        customerName: form.customerName,
        customerPhone: form.customerPhone,
        device: form.device,
        serialNumber: optional(form.serialNumber),
        accessories: optional(form.accessories),
        reportedFault: form.reportedFault,
        condition: optional(form.condition),
        estimateCents,
        depositCents,
      });
      if (result.status === 'invalid') {
        setMessage(result.message);
        return;
      }
      if (result.status === 'cash_closed') {
        setMessage('Abre la caja para recibir el anticipo, o recibe el equipo sin anticipo.');
        return;
      }
      const printed = await repairsApi.print(result.order.id).then(
        (outcome) => outcome.status === 'printed',
        () => false,
      );
      onCreated(result.order, printed);
    });

  return (
    <section className="repair-reception" aria-label="Recibir equipo">
      <div className="form-grid">
        <Field label="Nombre del cliente" value={form.customerName} onChange={set('customerName')} autoFocus maxLength={120} />
        <Field label="Teléfono" value={form.customerPhone} onChange={set('customerPhone')} maxLength={20} hint="10 dígitos, para avisarle" />
        <Field label="Equipo" value={form.device} onChange={set('device')} maxLength={120} hint="Por ejemplo «Taladro Truper 1/2»" />
        <Field label="Número de serie" value={form.serialNumber} onChange={set('serialNumber')} maxLength={60} {...(serialTrace === null ? {} : { hint: describeSerialTrace(serialTrace) })} />
        <Field label="Accesorios que deja" value={form.accessories} onChange={set('accessories')} maxLength={200} />
        <Field label="Falla que reporta" value={form.reportedFault} onChange={set('reportedFault')} maxLength={500} />
        <Field label="Cómo llega (rayones, golpes)" value={form.condition} onChange={set('condition')} maxLength={500} />
        <Field label="Presupuesto estimado" value={form.estimate} onChange={set('estimate')} numeric="decimal" maxLength={12} hint="Déjalo vacío si aún no se sabe" />
        <Field label="Anticipo en efectivo" value={form.deposit} onChange={set('deposit')} numeric="decimal" maxLength={12} onEnter={save} hint="Entra a la caja abierta" />
      </div>
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" disabled={isBusy} onClick={onCancel}>
          Volver
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={save}>
          Guardar e imprimir
        </button>
      </div>
    </section>
  );
}

interface RepairDetailProps {
  readonly repairsApi: Pick<RepairsApi, 'get' | 'changeStatus' | 'print' | 'preview' | 'usePart' | 'deliver' | 'peekCardFolio' | 'claimWarranty'>;
  readonly posApi: Pick<PosApi, 'findProductByCode' | 'searchProducts'>;
  readonly orderId: string;
  readonly user: UserSummary;
  readonly onBack: () => void;
  /** Opens another order, such as the warranty claim just opened, with a line to show above it. */
  readonly onOpen: (orderId: string, text: string) => void;
  readonly onInfo: (text: string | null) => void;
  /** Tells the panel while the balance is being charged, so Esc goes back to the total instead of closing. */
  readonly onChargingChange: (isCharging: boolean) => void;
  readonly photosApi?: RepairPhotosApi;
}

interface PendingChange {
  /** A state to move to, or `claim` to open a warranty claim (F2-25). */
  readonly toStatus: RepairStatus | 'claim';
  readonly estimate: string;
  readonly note: string;
  readonly pin: string;
}

function RepairDetail({ repairsApi, posApi, orderId, user, onBack, onOpen, onInfo, onChargingChange, photosApi }: RepairDetailProps): ReactElement {
  const [order, setOrder] = useState<RepairOrder | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => {
    repairsApi.get(orderId).then(setOrder, () => setMessage('No se pudo leer la orden.'));
  }, [repairsApi, orderId, setMessage]);

  if (order === null) {
    return (
      <section className="quote-detail" aria-busy="true">
        <Message text={message} />
      </section>
    );
  }

  const needsOwnerPin = pending?.toStatus === 'cancelled' && user.role !== 'owner';

  const applyChange = (): void =>
    run(async () => {
      if (pending === null || pending.toStatus === 'claim') {
        return;
      }
      const toStatus = pending.toStatus;
      const estimateCents = pending.toStatus === 'quoted' ? readTypedCents(pending.estimate) : null;
      if (pending.toStatus === 'quoted' && (estimateCents === null || pending.estimate.trim() === '')) {
        setMessage('Escribe el presupuesto, por ejemplo 520 o 520.50.');
        return;
      }
      const result = await repairsApi.changeStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus,
        estimateCents,
        note: pending.note.trim() === '' ? null : pending.note,
        ...(needsOwnerPin ? { ownerPin: pending.pin } : {}),
      });
      const problem = changeProblem(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      if (result.status === 'changed') {
        setOrder(result.order);
        setPending(null);
        onInfo(`La orden ${result.order.folio} quedó «${REPAIR_STATUS_LABELS[result.order.status]}».`);
      }
    });

  const showPreview = (): void =>
    run(async () => {
      setPreview(await repairsApi.preview(order.id));
    });

  const print = (): void =>
    run(async () => {
      const result = await repairsApi.print(order.id);
      if (result.status === 'no_printer') {
        setMessage('No hay impresora de tickets configurada. El dueño la elige en Ajustes.');
      } else if (result.status === 'failed') {
        setMessage(`No se pudo imprimir: ${result.message}`);
      } else {
        setPreview(null);
        setOrder(await repairsApi.get(order.id));
        onInfo(`Se imprimió el comprobante de ${order.folio}.`);
      }
    });

  const isClosed = FINAL_REPAIR_STATUSES.includes(order.status);

  return (
    <section className="quote-detail" aria-label={`Orden ${order.folio}`}>
      <header className="quote-detail-header">
        <h3>
          {order.folio}{' '}
          <span className="badge" data-tone={order.status}>
            {REPAIR_STATUS_LABELS[order.status]}
          </span>
        </h3>
        <p>
          {order.customerName} · {order.customerPhone} · Recibió {order.receivedByName} el {formatSaleMoment(order.receivedAt)}
        </p>
      </header>
      <dl className="repair-facts">
        {order.warrantyOf !== null && (
          <>
            <dt>Garantía de</dt>
            <dd aria-label="Garantía de">
              {order.warrantyOf.folio} · sin cobro{order.warrantyOf.authorizedByName === null ? '' : ` · abierta vencida por ${order.warrantyOf.authorizedByName}`}
            </dd>
          </>
        )}
        <dt>Equipo</dt>
        <dd>{order.device}</dd>
        {order.serialNumber !== null && (
          <>
            <dt>Serie</dt>
            <dd>{order.serialNumber}</dd>
          </>
        )}
        {order.accessories !== null && (
          <>
            <dt>Deja</dt>
            <dd>{order.accessories}</dd>
          </>
        )}
        <dt>Falla</dt>
        <dd>{order.reportedFault}</dd>
        {order.condition !== null && (
          <>
            <dt>Llega con</dt>
            <dd>{order.condition}</dd>
          </>
        )}
        <dt>Presupuesto</dt>
        <dd>{order.estimateCents === null ? 'Por definir' : formatCents(order.estimateCents)}</dd>
        <dt>Anticipo</dt>
        <dd>{formatCents(order.depositCents)}</dd>
        {order.delivery !== null && <DeliveryFacts delivery={order.delivery} />}
      </dl>
      {photosApi !== undefined && <RepairPhotosPanel order={order} photosApi={photosApi} />}
      <RepairPartsPanel
        order={order}
        posApi={posApi}
        repairsApi={repairsApi}
        onChanged={(changed, text) => {
          setOrder(changed);
          onInfo(text);
        }}
      />
      <Message text={message} />
      {preview !== null && (
        <figure className="ticket-preview">
          <pre aria-label="Vista del comprobante">{preview.join('\n')}</pre>
          <div className="order-actions">
            <button type="button" className="button" disabled={isBusy} onClick={() => setPreview(null)}>
              Cerrar vista
            </button>
            <button type="button" className="button button-primary" disabled={isBusy} onClick={print}>
              Imprimir
            </button>
          </div>
        </figure>
      )}
      {pending?.toStatus === 'delivered' && (
        <RepairDeliveryForm
          order={order}
          repairsApi={repairsApi}
          onCancel={() => setPending(null)}
          onChargingChange={onChargingChange}
          onDelivered={(outcome) => {
            setOrder(outcome.order);
            setPending(null);
            onInfo(deliveredText(outcome));
          }}
        />
      )}
      {pending?.toStatus === 'claim' && (
        <RepairWarrantyClaim
          order={order}
          user={user}
          repairsApi={repairsApi}
          onCancel={() => setPending(null)}
          onClaimed={(claim, printed) => onOpen(claim.id, `Reclamo de garantía ${claim.folio} abierto.${printed ? ' Se imprimió el comprobante.' : ''}`)}
        />
      )}
      {pending !== null && pending.toStatus !== 'delivered' && pending.toStatus !== 'claim' && (
        <section className="quote-cancel" aria-label={REPAIR_ACTION_LABELS[pending.toStatus as RepairStatus]}>
          {pending.toStatus === 'quoted' && (
            <Field label="Presupuesto" value={pending.estimate} onChange={(estimate) => setPending({ ...pending, estimate })} numeric="decimal" autoFocus maxLength={12} />
          )}
          <Field label="Nota (opcional)" value={pending.note} onChange={(note) => setPending({ ...pending, note })} autoFocus={pending.toStatus !== 'quoted'} maxLength={500} {...(needsOwnerPin ? {} : { onEnter: applyChange })} />
          {needsOwnerPin && <Field label="PIN del dueño" type="password" numeric="integer" value={pending.pin} onChange={(pin) => setPending({ ...pending, pin })} maxLength={12} onEnter={applyChange} />}
          {pending.toStatus === 'cancelled' && order.depositCents > 0 && <p className="dialog-hint">Se devuelven {formatCents(order.depositCents)} del anticipo en efectivo.</p>}
          <div className="order-actions">
            <button type="button" className="button" disabled={isBusy} onClick={() => setPending(null)}>
              No cambiar
            </button>
            <button type="button" className={pending.toStatus === 'cancelled' ? 'button button-danger' : 'button button-primary'} disabled={isBusy} onClick={applyChange}>
              Confirmar: {REPAIR_STATUS_LABELS[pending.toStatus as RepairStatus]}
            </button>
          </div>
        </section>
      )}
      <div className="order-actions">
        <button type="button" className="button" onClick={onBack}>
          Volver a la lista
        </button>
        <button type="button" className="button" disabled={isBusy} onClick={showPreview}>
          Ver e imprimir comprobante
        </button>
        {!isClosed &&
          REPAIR_TRANSITIONS[order.status].map((target) => (
            <button
              key={target}
              type="button"
              className={target === 'cancelled' || target === 'returned' ? 'button button-danger' : 'button button-primary'}
              disabled={isBusy}
              onClick={() => {
                setMessage(null);
                setPending({ toStatus: target, estimate: '', note: '', pin: '' });
              }}
            >
              {REPAIR_ACTION_LABELS[target]}
            </button>
          ))}
        {order.status === 'delivered' && order.delivery !== null && (
          <button
            type="button"
            className="button button-primary"
            disabled={isBusy}
            onClick={() => {
              setMessage(null);
              setPending({ toStatus: 'claim', estimate: '', note: '', pin: '' });
            }}
          >
            Reclamar garantía
          </button>
        )}
      </div>
      <section className="quote-history" aria-label="Historial de la orden">
        <h4>Historial</h4>
        <ol>
          <li>
            {formatSaleMoment(order.receivedAt)} · Recibido por {order.receivedByName}
          </li>
          {order.history.map((change) => (
            <li key={change.id}>
              {formatSaleMoment(change.changedAt)} · {REPAIR_STATUS_LABELS[change.toStatus]} por {change.changedByName}
              {change.estimateCents === null ? '' : ` · Presupuesto ${formatCents(change.estimateCents)}`}
              {change.note === null ? '' : ` · ${change.note}`}
            </li>
          ))}
        </ol>
      </section>
    </section>
  );
}

const PAYMENT_LABELS: Readonly<Record<RepairPaymentMethod, string>> = { cash: 'Efectivo', card_manual: 'Tarjeta', transfer: 'Transferencia' };

/** What the panel says once a device was handed over: its state, the change, the card folios and the receipt. */
function deliveredText({ order, printed, changeCents, cardFolios }: DeliveryOutcome): string {
  const parts = [`La orden ${order.folio} quedó «${REPAIR_STATUS_LABELS.delivered}».`];
  if (changeCents > 0) {
    parts.push(`Cambio ${formatCents(changeCents)}.`);
  }
  if (cardFolios.length > 0) {
    parts.push(`Folio de tarjeta ${cardFolios.join(', ')}.`);
  }
  if (printed) {
    parts.push('Se imprimió el comprobante de entrega.');
  }
  return parts.join(' ');
}

/** What was charged on delivery, how it was paid, and until when the repair is guaranteed. */
function DeliveryFacts({ delivery }: { readonly delivery: RepairDelivery }): ReactElement {
  const state = warrantyState(delivery, localDay(new Date()));
  const paidWith = delivery.payments
    .map((payment) => `${PAYMENT_LABELS[payment.method]} ${formatCents(payment.amountCents)}${payment.localFolio === null ? '' : ` (folio ${payment.localFolio})`}`)
    .join(' · ');
  return (
    <>
      <dt>Total</dt>
      <dd>{formatCents(delivery.totalCents)}</dd>
      <dt>Cobrado al entregar</dt>
      <dd aria-label="Cobrado al entregar">
        {formatCents(delivery.balanceCents)}
        {paidWith === '' ? '' : ` · ${paidWith}`}
      </dd>
      <dt>Garantía</dt>
      <dd>
        {delivery.warrantyUntil === null
          ? 'Sin garantía'
          : `${String(delivery.warrantyDays)} días, hasta el ${formatWarrantyDay(delivery.warrantyUntil)} · ${state === 'active' ? 'Vigente' : 'Vencida'}`}
      </dd>
    </>
  );
}

/** @returns the message of a change that did not happen, or null when it did */
function changeProblem(result: ChangeRepairStatusResult): string | null {
  switch (result.status) {
    case 'changed':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Esa orden ya no existe.';
    case 'cash_closed':
      return 'Abre la caja para devolver el anticipo.';
    case 'authorization_required':
      return 'Escribe el PIN del dueño para cancelar la orden.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${String(result.attemptsLeft)} intentos.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos.';
  }
}
