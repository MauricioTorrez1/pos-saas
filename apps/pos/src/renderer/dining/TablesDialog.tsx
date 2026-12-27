import { formatCents } from '@pos-saas/money';
import { useCallback, useEffect, useState, type ReactElement } from 'react';

import type { ModifierGroup, SaleModifier } from '../../shared/composition';
import {
  DINING_REFUSAL_MESSAGES,
  MAX_COVERS,
  MAX_LINE_NOTE_LENGTH,
  TABLE_GRID,
  type DiningApi,
  type DiningOverview,
  type DiningResult,
  type DiningTableView,
  type TableCharge,
  type TableCheckView,
  type TableLineView,
} from '../../shared/dining';
import type { CatalogProduct, PosApi } from '../../shared/pos-api';
import { ModifierPicker } from '../sale/ModifierPicker';
import { formatQuantity } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';

interface TablesDialogProps {
  readonly api: DiningApi;
  readonly posApi: Pick<PosApi, 'searchProducts'>;
  readonly isOwner: boolean;
  /** Called with the lines to charge; the sale screen rings them up. */
  readonly onCharge: (charge: TableCharge) => void;
  readonly onClose: () => void;
}

/** What the waiter is doing with the check on the screen, besides adding dishes. */
type Pending =
  | { readonly kind: 'void'; readonly line: TableLineView; readonly reason: string }
  | { readonly kind: 'move' }
  | { readonly kind: 'merge' }
  | null;

/**
 * Says what a ticket outcome means for the waiter.
 *
 * @param tickets the tickets made
 * @returns one sentence
 */
export function describeTickets(tickets: readonly { readonly stationName: string; readonly number: number; readonly problem: string | null }[]): string {
  const failed = tickets.filter((ticket) => ticket.problem !== null);
  const sent = tickets.map((ticket) => `${ticket.stationName} (comanda ${ticket.number})`).join(', ');
  return failed.length === 0
    ? `Enviado a ${sent}.`
    : `Enviado a ${sent}, pero no imprimió en ${failed.map((ticket) => ticket.stationName).join(', ')}: revisa la impresora.`;
}

/**
 * The screen «Mesas» of a restaurant (F4-19, ADR 0157): the map of the tables, and the open check of the one chosen. The
 * waiter adds dishes with their options and a note, sends the new ones to the kitchen (one ticket per station), voids a
 * dish already sent with a reason, splits a line, moves or joins checks, and charges all or some lines in the normal
 * sale screen. Everything lives in this register, so it works without internet and survives a restart.
 *
 * @param props.api the tables of this register
 * @param props.posApi to look up products
 * @param props.isOwner whether the person may choose the printer of each station
 * @param props.onCharge receives the lines to charge
 * @param props.onClose goes back to the sale
 * @returns the dialog
 */
export function TablesDialog({ api, posApi, isOwner, onCharge, onClose }: TablesDialogProps): ReactElement {
  const [overview, setOverview] = useState<DiningOverview | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [check, setCheck] = useState<TableCheckView | null>(null);
  const [covers, setCovers] = useState('2');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<readonly CatalogProduct[]>([]);
  const [note, setNote] = useState('');
  const [choosing, setChoosing] = useState<(CatalogProduct & { readonly modifierGroups: readonly ModifierGroup[] }) | null>(null);
  const [toCharge, setToCharge] = useState<readonly string[]>([]);
  const [pending, setPending] = useState<Pending>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const refresh = useCallback(async (): Promise<void> => {
    const next = await api.overview();
    setOverview(next);
    const table = next.tables.find((candidate) => candidate.id === selectedTableId);
    setCheck(table?.check == null ? null : await api.check(table.check.id));
  }, [api, selectedTableId]);

  useEffect(() => {
    run(refresh);
  }, [refresh]);

  useWindowKeys({ Escape: pending === null && choosing === null ? onClose : () => setPending(null) }, choosing !== null);

  const apply = (result: DiningResult): void => {
    if (result.status === 'refused') {
      setMessage(DINING_REFUSAL_MESSAGES[result.reason]);
      return;
    }
    setCheck(result.check);
    setPending(null);
  };

  const table = overview?.tables.find((candidate) => candidate.id === selectedTableId) ?? null;

  const openTable = (): void =>
    run(async () => {
      const count = Number.parseInt(covers, 10);
      if (table === null || !Number.isInteger(count) || count < 1 || count > MAX_COVERS) {
        setMessage(`Escribe cuántas personas son, de 1 a ${MAX_COVERS}.`);
        return;
      }
      apply(await api.open({ tableId: table.id, covers: count }));
      setOverview(await api.overview());
    });

  const lookUp = (): void =>
    run(async () => {
      setResults(search.trim() === '' ? [] : (await posApi.searchProducts(search.trim())).slice(0, 8));
    });

  const addProduct = (product: CatalogProduct, modifiers: readonly SaleModifier[]): void =>
    run(async () => {
      if (check === null) {
        return;
      }
      apply(
        await api.addLine({
          orderId: check.id,
          productId: product.id,
          quantityMilli: 1000,
          modifierOptionIds: modifiers.map((modifier) => modifier.optionId),
          note: note.trim() === '' ? null : note.trim(),
        }),
      );
      setNote('');
      setChoosing(null);
    });

  const pick = (product: CatalogProduct): void => {
    if (product.modifierGroups !== undefined && product.modifierGroups.length > 0) {
      setChoosing({ ...product, modifierGroups: product.modifierGroups });
    } else {
      addProduct(product, []);
    }
  };

  const sendToKitchen = (): void =>
    run(async () => {
      if (check === null) {
        return;
      }
      const result = await api.sendToKitchen(check.id);
      if (result.status === 'refused') {
        setMessage(DINING_REFUSAL_MESSAGES[result.reason]);
        return;
      }
      setCheck(result.check);
      setInfo(describeTickets(result.tickets));
    });

  const charge = (): void =>
    run(async () => {
      if (check === null) {
        return;
      }
      const result = await api.prepareCharge({ orderId: check.id, lineIds: toCharge });
      if (result.status === 'refused') {
        setMessage(DINING_REFUSAL_MESSAGES[result.reason]);
        return;
      }
      onCharge(result.charge);
    });

  const otherTables = (overview?.tables ?? []).filter((candidate) => candidate.id !== selectedTableId);

  const chooseTarget = (target: DiningTableView): void =>
    run(async () => {
      if (check === null || pending === null) {
        return;
      }
      if (pending.kind === 'move') {
        apply(await api.move({ orderId: check.id, tableId: target.id }));
        setSelectedTableId(target.id);
      } else if (pending.kind === 'merge' && target.check !== null) {
        apply(await api.merge({ orderId: check.id, intoOrderId: target.check.id }));
        setSelectedTableId(target.id);
      }
      setOverview(await api.overview());
    });

  if (overview !== null && !overview.enabled) {
    return (
      <ModalDialog titleId="tables-title" className="tables-dialog">
        <h2 id="tables-title">Mesas</h2>
        <p className="notice notice-info">El dueño todavía no enciende el módulo de restaurante en el panel.</p>
        <div className="payment-actions">
          <button type="button" className="button" onClick={onClose}>
            Cerrar <kbd>Esc</kbd>
          </button>
        </div>
      </ModalDialog>
    );
  }

  return (
    <ModalDialog titleId="tables-title" className="tables-dialog">
      <h2 id="tables-title">Mesas</h2>
      <div className="tables-layout">
        <div
          className="tables-map"
          role="grid"
          aria-label="Mapa de mesas"
          style={{ gridTemplateColumns: `repeat(${TABLE_GRID.columns}, 1fr)`, gridTemplateRows: `repeat(${TABLE_GRID.rows}, 3.5rem)` }}
        >
          {(overview?.tables ?? []).map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="gridcell"
              className={`tables-table${candidate.check === null ? '' : ' tables-table-busy'}${candidate.id === selectedTableId ? ' tables-table-selected' : ''}`}
              style={{ gridColumn: candidate.x + 1, gridRow: candidate.y + 1 }}
              aria-label={`Mesa ${candidate.name}${candidate.check === null ? ', libre' : `, ocupada, ${formatCents(candidate.check.pendingCents)}`}`}
              onClick={() => {
                if (pending !== null && pending.kind !== 'void') {
                  chooseTarget(candidate);
                  return;
                }
                setSelectedTableId(candidate.id);
                setToCharge([]);
                setInfo(null);
                setMessage(null);
              }}
            >
              <strong>{candidate.name}</strong>
              <span>{candidate.check === null ? `${candidate.seats} lug.` : formatCents(candidate.check.pendingCents)}</span>
            </button>
          ))}
        </div>
        <section className="tables-check" aria-label="Cuenta de la mesa">
          {table === null && <p>Elige una mesa del mapa.</p>}
          {table !== null && check === null && (
            <>
              <h3>Mesa {table.name}</h3>
              <Field label="Personas" value={covers} onChange={setCovers} numeric="integer" autoFocus onEnter={openTable} />
              <button type="button" className="button button-primary" disabled={isBusy} onClick={openTable}>
                Abrir cuenta
              </button>
            </>
          )}
          {check !== null && (
            <>
              <h3>
                Mesa {check.tableName} · {check.covers} pers. · {formatCents(check.pendingCents)}
              </h3>
              <ul className="tables-lines" aria-label="Platillos de la cuenta">
                {check.lines.map((line) => (
                  <li key={line.id} className={line.voided || line.charged ? 'tables-line-done' : ''}>
                    {!line.voided && !line.charged && (
                      <input
                        type="checkbox"
                        aria-label={`Cobrar ${line.productName}`}
                        checked={toCharge.includes(line.id)}
                        onChange={(event) => setToCharge((current) => (event.target.checked ? [...current, line.id] : current.filter((id) => id !== line.id)))}
                      />
                    )}
                    <span>
                      {formatQuantity({ milli: line.quantityMilli, unit: line.unit })} {line.productName}
                      {line.modifiers.length > 0 && <small> ({line.modifiers.map((modifier) => modifier.optionName).join(', ')})</small>}
                      {line.note !== null && <small> «{line.note}»</small>}
                    </span>
                    <span>
                      {line.voided ? `Cancelado: ${line.voidReason ?? ''}` : line.charged ? 'Cobrado' : line.ticketNumber === null ? 'Nuevo' : `Comanda ${line.ticketNumber}`}
                    </span>
                    <span>{formatCents(line.amountCents)}</span>
                    {!line.voided && !line.charged && (
                      <span className="tables-line-actions">
                        {line.ticketNumber === null ? (
                          <button type="button" className="button-link" onClick={() => run(async () => apply(await api.removeLine({ orderId: check.id, lineId: line.id })))}>
                            Quitar
                          </button>
                        ) : (
                          <button type="button" className="button-link" onClick={() => setPending({ kind: 'void', line, reason: '' })}>
                            Cancelar
                          </button>
                        )}
                        {line.unit === 'piece' && line.quantityMilli > 1000 && (
                          <button
                            type="button"
                            className="button-link"
                            onClick={() => run(async () => apply(await api.splitLine({ orderId: check.id, lineId: line.id, quantityMilli: 1000 })))}
                          >
                            Separar 1
                          </button>
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {pending?.kind === 'void' && (
                <div className="tables-void">
                  <Field
                    label={`Motivo para cancelar ${pending.line.productName}`}
                    value={pending.reason}
                    onChange={(reason) => setPending({ ...pending, reason })}
                    autoFocus
                    maxLength={120}
                    onEnter={() => run(async () => apply(await api.voidLine({ orderId: check.id, lineId: pending.line.id, reason: pending.reason })))}
                  />
                  <button
                    type="button"
                    className="button"
                    disabled={pending.reason.trim() === '' || isBusy}
                    onClick={() => run(async () => apply(await api.voidLine({ orderId: check.id, lineId: pending.line.id, reason: pending.reason })))}
                  >
                    Cancelar platillo
                  </button>
                </div>
              )}
              {(pending?.kind === 'move' || pending?.kind === 'merge') && (
                <p className="notice notice-info" role="note">
                  {pending.kind === 'move' ? 'Toca la mesa libre a donde se cambian.' : 'Toca la mesa ocupada con la que se junta esta cuenta.'}{' '}
                  {otherTables.length === 0 ? 'No hay otras mesas.' : ''}
                </p>
              )}
              <div className="tables-add">
                <Field label="Agregar producto" value={search} onChange={setSearch} onEnter={lookUp} maxLength={60} />
                <Field label="Nota para cocina" value={note} onChange={setNote} maxLength={MAX_LINE_NOTE_LENGTH} />
                {results.length > 0 && (
                  <ul className="tables-results" aria-label="Productos encontrados">
                    {results.map((product) => (
                      <li key={product.id}>
                        <button type="button" className="button-link" onClick={() => pick(product)}>
                          {product.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="payment-actions">
                <button type="button" className="button" disabled={isBusy} onClick={sendToKitchen}>
                  Mandar a cocina
                </button>
                <button type="button" className="button" disabled={isBusy} onClick={() => setPending({ kind: 'move' })}>
                  Cambiar de mesa
                </button>
                <button type="button" className="button" disabled={isBusy} onClick={() => setPending({ kind: 'merge' })}>
                  Juntar mesas
                </button>
                <button type="button" className="button" disabled={isBusy} onClick={() => run(async () => apply(await api.cancel(check.id)))}>
                  Cerrar cuenta vacía
                </button>
                <button type="button" className="button button-primary" disabled={isBusy || check.pendingCents === 0} onClick={charge}>
                  {toCharge.length === 0 ? 'Cobrar todo' : `Cobrar ${toCharge.length} seleccionados`}
                </button>
              </div>
            </>
          )}
          {info !== null && (
            <p className="notice notice-info" role="status">
              {info}
            </p>
          )}
          <Message text={message} />
        </section>
      </div>
      {isOwner && (overview?.stations.length ?? 0) > 0 && <StationPrinters api={api} overview={overview!} onSaved={() => run(refresh)} />}
      <div className="payment-actions">
        <button type="button" className="button" onClick={onClose}>
          Volver <kbd>Esc</kbd>
        </button>
      </div>
      {choosing !== null && <ModifierPicker product={choosing} onConfirm={(modifiers) => addProduct(choosing, modifiers)} onCancel={() => setChoosing(null)} />}
    </ModalDialog>
  );
}

/** Where each station prints on this register; only the owner sees it. */
function StationPrinters({ api, overview, onSaved }: { readonly api: DiningApi; readonly overview: DiningOverview; readonly onSaved: () => void }): ReactElement {
  const [paths, setPaths] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(overview.stations.map((station) => [station.id, station.printer ?? ''])));
  const { isBusy, message, run } = useAction();
  return (
    <details className="tables-printers">
      <summary>Impresoras de cocina</summary>
      {overview.stations.map((station) => (
        <Field
          key={station.id}
          label={`${station.name} (vacío: impresora de tickets)`}
          value={paths[station.id] ?? ''}
          onChange={(value) => setPaths((current) => ({ ...current, [station.id]: value }))}
          maxLength={200}
        />
      ))}
      <button
        type="button"
        className="button"
        disabled={isBusy}
        onClick={() =>
          run(async () => {
            for (const station of overview.stations) {
              const path = (paths[station.id] ?? '').trim();
              await api.setStationPrinter({ stationId: station.id, sharePath: path === '' ? null : path });
            }
            onSaved();
          })
        }
      >
        Guardar impresoras
      </button>
      <Message text={message} />
    </details>
  );
}
