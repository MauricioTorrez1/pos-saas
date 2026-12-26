import { useEffect, useState, type ReactElement } from 'react';

import { parseQuantity, type Unit } from '@pos-saas/money';

import { MAX_TRANSFER_NOTE_LENGTH, type TransferStatus, type TransfersApi, type TransfersOverview, type TransferSummary } from '../../shared/branches';
import type { CatalogProduct, PosApi } from '../../shared/pos-api';
import { describeRefusal } from '../purchasing/order-form';
import { formatQuantity, formatSaleMoment } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';

type Tab = 'incoming' | 'sent' | 'send';

const TAB_LABELS: Readonly<Record<Tab, string>> = { incoming: 'Por recibir', sent: 'Enviados', send: 'Enviar' };

const STATUS_LABELS: Readonly<Record<TransferStatus, string>> = {
  sent: 'En camino',
  received: 'Recibido',
  received_with_differences: 'Recibido con diferencias',
};

interface DraftLine {
  readonly product: Pick<CatalogProduct, 'id' | 'name' | 'unit'>;
  readonly quantityText: string;
}

interface TransfersDialogProps {
  readonly api: TransfersApi;
  readonly posApi: Pick<PosApi, 'searchProducts'>;
  readonly isOwner: boolean;
  readonly onClose: () => void;
  /** Called after a transfer was received or sent, so the notices count again. */
  readonly onChanged?: () => void;
}

/**
 * Says how a transfer is going, the way the screen shows it.
 *
 * @param status the state computed from what was sent and what arrived
 * @returns such as «En camino» or «Recibido con diferencias»
 */
export function transferStatusLabel(status: TransferStatus): string {
  return STATUS_LABELS[status];
}

/**
 * Reads what the person typed as a quantity, or null when it is not one.
 *
 * @param text what was typed
 * @param unit the unit of the product
 * @returns the quantity in thousandths, or null
 */
export function quantityMilliOf(text: string, unit: Unit): number | null {
  try {
    const { milli } = parseQuantity(text.trim(), unit);
    return milli >= 0 ? milli : null;
  } catch {
    return null;
  }
}

/**
 * The screen «Traspasos» (F4-06, ADR 0151): what is on its way to this branch, what left it, and a form to send goods to
 * another branch. Everything works without internet: a transfer sent or received waits in the outbox like a sale.
 *
 * @param props.api bridge of the transfers
 * @param props.posApi to find the products to send
 * @param props.isOwner whether the person is the owner; a cashier sends with the PIN of the owner
 * @param props.onClose closes the screen
 * @param props.onChanged called after a change
 * @returns the dialog
 */
export function TransfersDialog({ api, posApi, isOwner, onClose, onChanged }: TransfersDialogProps): ReactElement {
  const [overview, setOverview] = useState<TransfersOverview | null>(null);
  const [tab, setTab] = useState<Tab>('incoming');
  const [receiving, setReceiving] = useState<TransferSummary | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => {
    setOverview(await api.overview());
  };

  useEffect(() => {
    load().catch(() => setMessage('No se pudieron leer los traspasos. Intenta de nuevo.'));
  }, [api]);

  useWindowKeys({ Escape: receiving === null ? onClose : () => setReceiving(null) }, isBusy);

  const changed = async (text: string): Promise<void> => {
    setNote(text);
    setReceiving(null);
    await load();
    onChanged?.();
  };

  return (
    <ModalDialog titleId="transfers-title" className="cash order-dialog">
      <h2 id="transfers-title">Traspasos</h2>
      {overview === null ? (
        <p>Leyendo los traspasos…</p>
      ) : overview.ownBranch === null ? (
        <p>Esta caja todavía no sabe de qué sucursal es. Conéctala a la nube y espera a que se sincronice para enviar o recibir traspasos.</p>
      ) : (
        <>
          <p className="hint">Sucursal de esta caja: {overview.ownBranch.name}</p>
          <div role="tablist" aria-label="Traspasos" className="dialog-tabs">
            {(Object.keys(TAB_LABELS) as Tab[]).map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                onClick={() => {
                  setTab(name);
                  setNote(null);
                  setMessage(null);
                }}
              >
                {TAB_LABELS[name]}
                {name === 'incoming' && overview.incoming.length > 0 ? ` (${overview.incoming.length})` : ''}
              </button>
            ))}
          </div>
          {note !== null && <p className="notice success">{note}</p>}
          <Message text={message} />
          {tab === 'incoming' && receiving === null && <TransferList transfers={overview.incoming} empty="No hay traspasos en camino a esta sucursal." onReceive={setReceiving} />}
          {tab === 'incoming' && receiving !== null && (
            <ReceiveForm
              transfer={receiving}
              isBusy={isBusy}
              onCancel={() => setReceiving(null)}
              onReceive={(lines, receiveNote) =>
                run(async () => {
                  const result = await api.receive({ transferId: receiving.id, note: receiveNote, lines });
                  if (result.status === 'received') {
                    await changed(result.transfer.status === 'received' ? 'Listo. La mercancía ya está en la existencia de esta caja.' : 'Listo. Quedó recibido con diferencias, y el dueño lo verá en el panel.');
                  } else if (result.status === 'already_received') {
                    await changed('Ese traspaso ya se había recibido.');
                  } else {
                    setMessage('Ese traspaso no es para esta sucursal.');
                  }
                })
              }
            />
          )}
          {tab === 'sent' && <TransferList transfers={overview.sent} empty="Esta sucursal no ha enviado traspasos." />}
          {tab === 'send' && (
            <SendForm
              overview={overview}
              posApi={posApi}
              isOwner={isOwner}
              isBusy={isBusy}
              onMessage={setMessage}
              onSend={(request) =>
                run(async () => {
                  const result = await api.send(request);
                  if (result.status === 'sent') {
                    setTab('sent');
                    await changed(`Listo. El traspaso salió a ${result.transfer.destinationBranch.name}. Se enviará a la nube en cuanto haya internet.`);
                  } else if (result.status === 'no_branch' || result.status === 'unknown_destination') {
                    setMessage('Elige una sucursal de destino.');
                  } else if (result.status === 'product_not_found') {
                    setMessage('Un producto ya no está en el catálogo.');
                  } else if (result.status === 'not_enough_serials') {
                    setMessage(`No hay suficientes piezas con número de serie de ${result.productName}.`);
                  } else {
                    setMessage(describeRefusal(result));
                  }
                })
              }
            />
          )}
        </>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={isBusy}>
          Cerrar
        </button>
      </div>
    </ModalDialog>
  );
}

function TransferList({ transfers, empty, onReceive }: { readonly transfers: readonly TransferSummary[]; readonly empty: string; readonly onReceive?: (transfer: TransferSummary) => void }): ReactElement {
  if (transfers.length === 0) {
    return <p>{empty}</p>;
  }
  return (
    <table className="order-lines" aria-label="Traspasos">
      <thead>
        <tr>
          <th scope="col">De</th>
          <th scope="col">A</th>
          <th scope="col">Salió</th>
          <th scope="col">Productos</th>
          <th scope="col">Estado</th>
          {onReceive !== undefined && <th scope="col">Acción</th>}
        </tr>
      </thead>
      <tbody>
        {transfers.map((transfer) => (
          <tr key={transfer.id}>
            <td>{transfer.sourceBranch.name}</td>
            <td>{transfer.destinationBranch.name}</td>
            <td>{formatSaleMoment(transfer.sentAt)}</td>
            <td>{transfer.lines.map((line) => `${line.productName} ${formatQuantity({ milli: line.quantityMilli, unit: line.unit })}`).join(', ')}</td>
            <td>{transferStatusLabel(transfer.status)}</td>
            {onReceive !== undefined && (
              <td>
                <button type="button" onClick={() => onReceive(transfer)}>
                  Recibir
                </button>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReceiveForm({
  transfer,
  isBusy,
  onCancel,
  onReceive,
}: {
  readonly transfer: TransferSummary;
  readonly isBusy: boolean;
  readonly onCancel: () => void;
  readonly onReceive: (lines: { lineId: string; receivedMilli: number }[], note: string | null) => void;
}): ReactElement {
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(transfer.lines.map((line) => [line.lineId, formatQuantity({ milli: line.quantityMilli, unit: line.unit }).split(' ')[0]!])),
  );
  const [receiveNote, setReceiveNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (): void => {
    const lines: { lineId: string; receivedMilli: number }[] = [];
    for (const line of transfer.lines) {
      const milli = quantityMilliOf(texts[line.lineId] ?? '', line.unit);
      if (milli === null || milli > line.quantityMilli) {
        setProblem(`Revisa lo que llegó de ${line.productName}: no puede ser más de lo que salió.`);
        return;
      }
      lines.push({ lineId: line.lineId, receivedMilli: milli });
    }
    setProblem(null);
    onReceive(lines, receiveNote.trim() === '' ? null : receiveNote.trim());
  };

  return (
    <section aria-label="Recibir traspaso">
      <h3>Recibir de {transfer.sourceBranch.name}</h3>
      <p className="hint">Cuenta lo que llegó. Si algo llegó de menos, escribe lo que sí llegó y quedará como recibido con diferencias.</p>
      {transfer.lines.map((line) => (
        <Field
          key={line.lineId}
          label={`${line.productName} (salió ${formatQuantity({ milli: line.quantityMilli, unit: line.unit })})`}
          value={texts[line.lineId] ?? ''}
          numeric={line.unit === 'piece' ? 'integer' : 'decimal'}
          onChange={(value) => setTexts((current) => ({ ...current, [line.lineId]: value }))}
        />
      ))}
      <Field label="Nota (opcional)" value={receiveNote} maxLength={MAX_TRANSFER_NOTE_LENGTH} onChange={setReceiveNote} />
      <Message text={problem} />
      <div className="dialog-actions">
        <button type="button" onClick={onCancel} disabled={isBusy}>
          Regresar
        </button>
        <button type="button" className="primary" onClick={submit} disabled={isBusy}>
          Recibir mercancía
        </button>
      </div>
    </section>
  );
}

function SendForm({
  overview,
  posApi,
  isOwner,
  isBusy,
  onMessage,
  onSend,
}: {
  readonly overview: TransfersOverview;
  readonly posApi: Pick<PosApi, 'searchProducts'>;
  readonly isOwner: boolean;
  readonly isBusy: boolean;
  readonly onMessage: (text: string | null) => void;
  readonly onSend: (request: Parameters<TransfersApi['send']>[0]) => void;
}): ReactElement {
  const [destination, setDestination] = useState(overview.destinations[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly CatalogProduct[]>([]);
  const [lines, setLines] = useState<readonly DraftLine[]>([]);
  const [sendNote, setSendNote] = useState('');
  const [pin, setPin] = useState('');

  if (overview.destinations.length === 0) {
    return <p>El negocio no tiene otra sucursal. El dueño las da de alta en el panel web, en «Sucursales».</p>;
  }

  const search = (): void => {
    if (query.trim() === '') {
      return;
    }
    posApi
      .searchProducts(query.trim())
      .then(setFound)
      .catch(() => onMessage('No se pudo buscar el producto.'));
  };

  const add = (product: CatalogProduct): void => {
    if (!lines.some((line) => line.product.id === product.id)) {
      setLines([...lines, { product, quantityText: '1' }]);
    }
    setFound([]);
    setQuery('');
  };

  const submit = (): void => {
    const parsed: { productId: string; quantityMilli: number }[] = [];
    for (const line of lines) {
      const milli = quantityMilliOf(line.quantityText, line.product.unit);
      if (milli === null || milli === 0) {
        onMessage(`Escribe cuánto sale de ${line.product.name}.`);
        return;
      }
      parsed.push({ productId: line.product.id, quantityMilli: milli });
    }
    if (parsed.length === 0) {
      onMessage('Agrega al menos un producto.');
      return;
    }
    if (!isOwner && pin === '') {
      onMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    onMessage(null);
    onSend({ destinationBranchId: destination, note: sendNote.trim() === '' ? null : sendNote.trim(), lines: parsed, ...(isOwner ? {} : { ownerPin: pin }) });
    setPin('');
  };

  return (
    <section aria-label="Enviar traspaso">
      <label className="payment-field">
        <span>Sucursal de destino</span>
        <select value={destination} onChange={(event) => setDestination(event.target.value)}>
          {overview.destinations.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
            </option>
          ))}
        </select>
      </label>
      <Field label="Buscar producto" value={query} onChange={setQuery} onEnter={search} hint="Escribe el nombre o el código y presiona Enter." />
      {found.length > 0 && (
        <ul className="search-results" aria-label="Productos encontrados">
          {found.slice(0, 8).map((product) => (
            <li key={product.id}>
              <button type="button" onClick={() => add(product)}>
                {product.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {lines.map((line) => (
        <div key={line.product.id} className="transfer-line">
          <Field
            label={`${line.product.name} (${line.product.unit === 'piece' ? 'piezas' : 'cantidad'})`}
            value={line.quantityText}
            numeric={line.product.unit === 'piece' ? 'integer' : 'decimal'}
            onChange={(value) => setLines(lines.map((other) => (other.product.id === line.product.id ? { ...other, quantityText: value } : other)))}
          />
          <button type="button" onClick={() => setLines(lines.filter((other) => other.product.id !== line.product.id))}>
            Quitar
          </button>
        </div>
      ))}
      <Field label="Nota (opcional)" value={sendNote} maxLength={MAX_TRANSFER_NOTE_LENGTH} onChange={setSendNote} />
      {!isOwner && <Field label="PIN del dueño" type="password" value={pin} numeric="integer" onChange={setPin} />}
      <p className="hint">La existencia sale de esta caja al enviar. Los lotes salen primero los que caducan antes.</p>
      <div className="dialog-actions">
        <button type="button" className="primary" onClick={submit} disabled={isBusy}>
          Enviar traspaso
        </button>
      </div>
    </section>
  );
}
