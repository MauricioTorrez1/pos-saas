import { Fragment, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { DashboardApi } from '../../shared/dashboard-api';
import { pesosLabel, quantityText } from '../../shared/dashboard-format';
import {
  DAY_SALE_METHOD_LABELS,
  DAY_SALE_METHODS,
  daySaleStatusLabel,
  type DaySale,
  type DaySaleMethod,
  type DaySalesList,
  type DaySalesScope,
} from '../../shared/day-sales';
import type { PrintTicketResult } from '../../shared/pos-api';
import { Field, Message } from '../ui/form-parts';
import { isDayText } from './period-input';

const TIME = new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' });
const DAY = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' });
const MAX_SEARCH_LENGTH = 40;
const FOLIO_TEXT = /^(t\d+-?)?\d+$/iu;

/** What the owner can narrow the list to. */
export type DaySaleFilter = 'all' | 'completed' | 'cancelled' | 'returned' | 'credit' | 'backdated';

const FILTER_LABELS: Readonly<Record<DaySaleFilter, string>> = {
  all: 'Todas',
  completed: 'Completadas',
  cancelled: 'Canceladas',
  returned: 'Con devolución',
  credit: 'A crédito',
  backdated: 'Día atrasado',
};

/** What a person can do with a sale from the list, through the dialogs that already guard it. */
export type DaySaleAction = 'cancel' | 'return';

interface DaySalesTabProps {
  readonly api: Pick<DashboardApi, 'getDaySales'>;
  /** The day or the open session the list is about. */
  readonly scope: DaySalesScope;
  readonly onScopeChange: (scope: DaySalesScope) => void;
  /** The day «Un día» goes back to from the open session. */
  readonly defaultDay: string;
  /** The PIN of an owner a cashier typed, or null. */
  readonly ownerPin: string | null;
  /** Whether the person sees the whole business; a cashier without the PIN sees only their own shift. */
  readonly hasFullAccess: boolean;
  /** Changes when F2 asks to read everything again. */
  readonly refreshKey: number;
  /** Prints the ticket of a sale again. Without it, there is no «Reimprimir». */
  readonly printTicket?: (saleId: string) => Promise<PrintTicketResult>;
  /** Opens the dialog that cancels or returns a sale, with its folio. Without it, there are no such buttons. */
  readonly onOpenSale?: (folio: string, action: DaySaleAction) => void;
  /** Says that the PIN typed was not accepted. */
  readonly onRefused: (message: string) => void;
}

function matchesFilter(sale: DaySale, filter: DaySaleFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'completed':
    case 'cancelled':
    case 'returned':
      return sale.status === filter;
    case 'credit':
      return sale.onCredit;
    case 'backdated':
      return sale.backdatedTo !== null;
  }
}

function matchesText(sale: DaySale, text: string): boolean {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') {
    return true;
  }
  // A folio as the customer reads it out, `T1-000012`, `000012` or `12`, is matched by its number alone.
  if (FOLIO_TEXT.test(wanted)) {
    const digits = wanted.replace(/^.*-/u, '').replace(/^0+/u, '');
    return sale.folio.replace(/^.*-/u, '').replace(/^0+/u, '').includes(digits);
  }
  return (sale.customerName ?? '').toLowerCase().includes(wanted) || sale.lines.some((line) => line.name.toLowerCase().includes(wanted));
}

/**
 * Applies the filters of the screen to the list.
 *
 * @param sales the sales of the list
 * @param filter the state chosen
 * @param cashier the name of the cashier chosen, or empty for all
 * @param method the way of payment chosen, or empty for all
 * @param text a folio, a customer or a product
 * @returns the sales that pass every filter, in the same order
 */
export function filterDaySales(sales: readonly DaySale[], filter: DaySaleFilter, cashier: string, method: DaySaleMethod | '', text: string): DaySale[] {
  return sales.filter(
    (sale) =>
      matchesFilter(sale, filter) &&
      (cashier === '' || (sale.cashierName ?? '') === cashier) &&
      (method === '' || sale.payments.some((payment) => payment.method === method)) &&
      matchesText(sale, text),
  );
}

function stateBadges(sale: DaySale): ReactElement {
  const tone = sale.status === 'cancelled' ? 'cancelled' : sale.status === 'returned' ? 'partial' : 'ok';
  return (
    <span className="day-sale-states">
      <span className="badge" data-tone={tone}>
        {daySaleStatusLabel(sale)}
      </span>
      {sale.onCredit && (
        <span className="badge" data-tone="partial">
          A crédito
        </span>
      )}
      {sale.backdatedTo !== null && <span className="count">Día atrasado</span>}
      {sale.movedFrom !== null && <span className="count">Movida de otro día</span>}
    </span>
  );
}

function payText(sale: DaySale): string {
  return sale.payments.length === 0 ? '—' : sale.payments.map((payment) => DAY_SALE_METHOD_LABELS[payment.method]).join(' + ');
}

function SaleDetail({ sale }: { readonly sale: DaySale }): ReactElement {
  return (
    <div className="day-sale-detail">
      <table aria-label={`Productos del ticket ${sale.folio}`}>
        <thead>
          <tr>
            <th scope="col">Producto</th>
            <th scope="col" className="line-number">
              Cantidad
            </th>
            <th scope="col" className="line-number">
              Importe
            </th>
            <th scope="col" className="line-number">
              Devuelto
            </th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((line, index) => (
            <tr key={`${sale.saleId}-${String(index)}`}>
              <td>{line.name}</td>
              <td className="line-number">{quantityText(line.quantityMilli, line.unit)}</td>
              <td className="line-number">{pesosLabel(line.totalCents)}</td>
              <td className="line-number">{line.returnedMilli === 0 ? '—' : quantityText(line.returnedMilli, line.unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Pagó: {sale.payments.map((payment) => `${DAY_SALE_METHOD_LABELS[payment.method]} ${pesosLabel(payment.amountCents)}`).join(' + ') || '—'}
        {sale.refundedCents > 0 && ` · Devuelto: ${pesosLabel(sale.refundedCents)}`}
        {sale.backdatedTo !== null && ` · Capturada después para el ${DAY.format(new Date(`${sale.backdatedTo}T00:00:00Z`))}`}
        {sale.movedFrom !== null && ` · Movida desde el ${DAY.format(new Date(`${sale.movedFrom}T00:00:00Z`))}; su dinero sigue en el corte donde se cobró`}
        {!sale.ticketPrinted && ' · El ticket no se imprimió al cobrar'}
      </p>
      {!sale.counts && <p className="notice notice-info">Esta venta se canceló completa: no cuenta en las ventas, en las devoluciones ni en el corte.</p>}
    </div>
  );
}

function TotalsBlock({ list }: { readonly list: DaySalesList }): ReactElement {
  const { totals } = list;
  const shown = totals.byMethod.filter((row) => row.salesCents !== 0 || row.refundsCents !== 0 || row.method === 'cash');
  return (
    <section className="day-sales-totals" aria-label="Totales del día">
      <table className="dashboard-table" aria-label="Totales por forma de pago">
        <caption>Totales por forma de pago</caption>
        <thead>
          <tr>
            <th scope="col">Forma de pago</th>
            <th scope="col">Ventas</th>
            <th scope="col">Devoluciones</th>
            <th scope="col">Neto</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.method}>
              <th scope="row">{DAY_SALE_METHOD_LABELS[row.method]}</th>
              <td>{pesosLabel(row.salesCents)}</td>
              <td>{pesosLabel(row.refundsCents)}</td>
              <td>{pesosLabel(row.netCents)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Venta neta</th>
            <td>{pesosLabel(totals.salesCents)}</td>
            <td>{pesosLabel(totals.returnsCents)}</td>
            <td>{pesosLabel(totals.netCents)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="notice notice-info" role="note">
        {totals.salesCount} venta(s) cuentan por {pesosLabel(totals.salesCents)}. {totals.cancelledCount} cancelada(s) por {pesosLabel(totals.cancelledCents)} ya no
        cuentan. Efectivo, Tarjeta y Transferencia «Neto» son lo que el corte espera de las ventas; el corte además suma el fondo, las entradas y salidas de
        efectivo y los abonos de clientes.
      </p>
    </section>
  );
}

/**
 * «Ventas del día» (E1-68): every charged sale of a day or of the open cash session with its ticket, who charged it, the
 * customer, how it was paid and what became of it; cancelled sales stay in the list, marked, and out of the totals
 * (ADR 0100). From a row the ticket is printed again, the sale is cancelled or returned through the dialogs that guard
 * those actions, and its products are shown.
 *
 * @param props.api bridge to the main process
 * @param props.scope the day or the open session
 * @param props.onScopeChange called when the person picks another day or the open session
 * @param props.defaultDay the day «Un día» goes back to
 * @param props.ownerPin the PIN of an owner a cashier typed
 * @param props.hasFullAccess whether the whole business is shown
 * @param props.refreshKey changes to read again
 * @param props.printTicket prints a ticket again
 * @param props.onOpenSale opens the dialog that cancels or returns a sale
 * @param props.onRefused says why a PIN was not accepted
 * @returns the tab
 */
export function DaySalesTab({ api, scope, onScopeChange, defaultDay, ownerPin, hasFullAccess, refreshKey, printTicket, onOpenSale, onRefused }: DaySalesTabProps): ReactElement {
  const [list, setList] = useState<DaySalesList | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [filter, setFilter] = useState<DaySaleFilter>('all');
  const [cashier, setCashier] = useState('');
  const [method, setMethod] = useState<DaySaleMethod | ''>('');
  const [text, setText] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [printKey, setPrintKey] = useState(0);
  const latest = useRef(0);
  const dayProblem = scope.kind === 'day' && !isDayText(scope.day);

  useEffect(() => {
    if (dayProblem) {
      return;
    }
    const ticket = latest.current + 1;
    latest.current = ticket;
    setIsLoading(true);
    api.getDaySales({ scope, ...(ownerPin === null ? {} : { ownerPin }) }).then(
      (result) => {
        if (ticket !== latest.current) {
          return;
        }
        setIsLoading(false);
        if (result.status === 'ok') {
          setList(result.list);
          setMessage(null);
        } else {
          onRefused(result.status === 'locked' ? 'Demasiados intentos con el PIN. Espera unos minutos.' : `El PIN no es correcto. Te quedan ${String(result.attemptsLeft)} intento(s).`);
        }
      },
      () => {
        if (ticket === latest.current) {
          setIsLoading(false);
          setMessage('No se pudieron leer las ventas. Intenta de nuevo.');
        }
      },
    );
  }, [api, scope, ownerPin, refreshKey, printKey, dayProblem, onRefused]);

  const cashiers = useMemo(() => [...new Set((list?.sales ?? []).map((sale) => sale.cashierName ?? ''))].filter((name) => name !== '').sort(), [list]);
  const visible = useMemo(() => filterDaySales(list?.sales ?? [], filter, cashier, method, text), [list, filter, cashier, method, text]);
  const visibleCounted = visible.filter((sale) => sale.counts);

  const reprint = (sale: DaySale): void => {
    if (printTicket === undefined) {
      return;
    }
    setNote(null);
    printTicket(sale.saleId).then(
      (result) => {
        if (result.status === 'printed') {
          setNote(`Ticket ${result.folio} ${sale.ticketPrinted ? 'reimpreso' : 'impreso'}.`);
          setPrintKey((key) => key + 1);
        } else {
          setMessage(result.status === 'printer_failed' ? `No se pudo imprimir el ticket ${result.folio}: ${result.message}.` : 'No encontramos esa venta. Actualiza la lista.');
        }
      },
      () => setMessage(`No se pudo imprimir el ticket ${sale.folio}. Intenta de nuevo.`),
    );
  };

  return (
    <section className="day-sales" aria-label="Ventas del día">
      {hasFullAccess ? (
        <div className="dashboard-controls">
          <div role="group" aria-label="Ventas de" className="segmented">
            <button type="button" className="segment" aria-pressed={scope.kind === 'day'} onClick={() => onScopeChange({ kind: 'day', day: scope.kind === 'day' ? scope.day : defaultDay })}>
              Un día
            </button>
            <button type="button" className="segment" aria-pressed={scope.kind === 'session'} onClick={() => onScopeChange({ kind: 'session' })}>
              Caja abierta
            </button>
          </div>
          {scope.kind === 'day' && (
            <label className="date-field">
              <span>Día</span>
              <input type="date" aria-label="Día de las ventas" value={scope.day} onChange={(event) => onScopeChange({ kind: 'day', day: event.target.value })} aria-invalid={dayProblem} />
            </label>
          )}
        </div>
      ) : (
        <p className="notice notice-info" role="note">
          Aquí ves las ventas que cobraste en la caja abierta.
        </p>
      )}
      {scope.kind === 'session' && list !== null && list.sessionOpenedAt === null && <p className="notice">No hay una caja abierta.</p>}
      <Message text={message} />
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <div className="day-sales-filters">
        <label className="payment-field">
          <span>Estado</span>
          <select aria-label="Estado" value={filter} onChange={(event) => setFilter(event.target.value as DaySaleFilter)}>
            {(Object.keys(FILTER_LABELS) as DaySaleFilter[]).map((key) => (
              <option key={key} value={key}>
                {FILTER_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="payment-field">
          <span>Cajero</span>
          <select aria-label="Cajero" value={cashier} onChange={(event) => setCashier(event.target.value)}>
            <option value="">Todos</option>
            {cashiers.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="payment-field">
          <span>Forma de pago</span>
          <select aria-label="Forma de pago" value={method} onChange={(event) => setMethod(event.target.value as DaySaleMethod | '')}>
            <option value="">Todas</option>
            {DAY_SALE_METHODS.map((key) => (
              <option key={key} value={key}>
                {DAY_SALE_METHOD_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <Field label="Buscar folio, cliente o producto" value={text} onChange={setText} maxLength={MAX_SEARCH_LENGTH} />
      </div>
      {list === null ? (
        <p className="sale-empty">{isLoading ? 'Leyendo las ventas…' : 'Sin datos.'}</p>
      ) : list.sales.length === 0 ? (
        <p className="sale-empty-title">No hay ventas cobradas{list.day === null ? ' en la caja abierta' : ' ese día'}.</p>
      ) : (
        <div className="scroll-area day-sales-list">
          <table aria-label="Ventas del día" aria-busy={isLoading}>
            <thead>
              <tr>
                <th scope="col">Ticket</th>
                <th scope="col">Hora</th>
                <th scope="col">Cajero</th>
                <th scope="col">Cliente</th>
                <th scope="col">Pago</th>
                <th scope="col" className="line-number">
                  Art.
                </th>
                <th scope="col" className="line-number">
                  Total
                </th>
                <th scope="col">Estado</th>
                <th scope="col">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((sale) => (
                <Fragment key={sale.saleId}>
                  <tr className={sale.counts ? undefined : 'day-sale-void'} data-status={sale.status}>
                    <td>{sale.folio}</td>
                    <td>{TIME.format(new Date(sale.countedAt))}</td>
                    <td>{sale.cashierName ?? '—'}</td>
                    <td>{sale.customerName ?? '—'}</td>
                    <td>{payText(sale)}</td>
                    <td className="line-number">{sale.lines.length}</td>
                    <td className="line-number">{pesosLabel(sale.totalCents)}</td>
                    <td>{stateBadges(sale)}</td>
                    <td className="day-sale-actions">
                      <button
                        type="button"
                        className="button button-small"
                        aria-expanded={openId === sale.saleId}
                        aria-label={`Ver el ticket ${sale.folio}`}
                        onClick={() => setOpenId(openId === sale.saleId ? null : sale.saleId)}
                      >
                        Ver
                      </button>
                      {printTicket !== undefined && (
                        <button type="button" className="button button-small" aria-label={`Reimprimir el ticket ${sale.folio}`} onClick={() => reprint(sale)}>
                          Reimprimir
                        </button>
                      )}
                      {onOpenSale !== undefined && sale.status !== 'cancelled' && (
                        <>
                          <button type="button" className="button button-small" aria-label={`Devolver del ticket ${sale.folio}`} onClick={() => onOpenSale(sale.folio, 'return')}>
                            Devolver
                          </button>
                          <button type="button" className="button button-danger button-small" aria-label={`Cancelar el ticket ${sale.folio}`} onClick={() => onOpenSale(sale.folio, 'cancel')}>
                            Cancelar
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                  {openId === sale.saleId && (
                    <tr className="day-sale-detail-row">
                      <td colSpan={9}>
                        <SaleDetail sale={sale} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={6}>
                  {visible.length === list.sales.length ? `${String(list.sales.length)} venta(s)` : `${String(visible.length)} de ${String(list.sales.length)} venta(s) con los filtros`}
                </th>
                <td className="line-number">{pesosLabel(visibleCounted.reduce((sum, sale) => sum + sale.totalCents, 0))}</td>
                <td colSpan={2}>sin las canceladas</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {list !== null && <TotalsBlock list={list} />}
    </section>
  );
}
