import { useEffect, useState, type ReactElement } from 'react';

import { retireRequestOf, type MissingCostProduct } from '../../shared/missing-costs';
import { costWithTaxE6 } from '../../shared/pricing';
import { formatUnitCost, type ProductAdminApi, type ProductPanelDetail, type UpdateProductResult } from '../../shared/product-admin';
import { formatQuantity, formatTaxLabel } from '../sale/format';
import { Message, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { keepNumeric } from '../ui/numeric';
import { useWindowKeys } from '../ui/use-window-keys';
import { RetireMissingCostDialog } from './RetireMissingCostDialog';
import { costBoxesOf, EMPTY_COST_BOXES, readCostBoxes, typeCostWithoutVat, typeCostWithVat, type CostBoxes } from './missing-cost-form';

/** The most products the list draws at once; the walk-through still visits all of them. */
const LISTED_LIMIT = 200;
const RETIRE_STALE = 'Este producto cambió mientras lo veías, así que no se eliminó. Ya cargué cómo está ahora: si sigues de acuerdo, oprime «Sí, eliminar».';
const LIST_FAILED = 'No se pudo leer la lista de productos sin costo. Cierra y vuelve a abrir; si sigue fallando, reinicia la caja.';

/** The bridge the review needs: the list, and the same reading and saving as the product panel (F10). */
export type MissingCostsProductApi = Pick<ProductAdminApi, 'getProductDetail' | 'updateProduct'> & Required<Pick<ProductAdminApi, 'listMissingCosts'>>;

/**
 * Tells whether a bridge of products can review the costs.
 *
 * @param api the bridge of products, if the register has one
 * @returns the bridge when it lists the products without cost, or undefined
 */
export function missingCostsApiOf(api: ProductAdminApi | undefined): MissingCostsProductApi | undefined {
  return api?.listMissingCosts === undefined ? undefined : (api as MissingCostsProductApi);
}

interface MissingCostsDialogProps {
  readonly productApi: MissingCostsProductApi;
  /** The owner needs no PIN, and a cashier types the one of an owner to save. */
  readonly isOwner: boolean;
  /** From a notice the walk-through starts at once, and «Terminar luego» closes; from the menu it goes back to the list. */
  readonly startWalking?: boolean;
  /** Called when the person closes, with how many products got a cost or were given up, so the screen behind can read its figures again. */
  readonly onClose: (savedCount: number) => void;
}

/** One round of the walk-through: the products in the order it visits them, and where it is. */
interface Walk {
  readonly queue: readonly MissingCostProduct[];
  readonly position: number;
}

/** The product the person asked to give up, as the register read it last, and why the last try wrote nothing. */
interface Retiring {
  readonly detail: ProductPanelDetail;
  readonly problem: string | null;
}

/** What to tell the person when saving wrote nothing. */
function describeRefusal(result: Exclude<UpdateProductResult, { status: 'updated' }>): string {
  switch (result.status) {
    case 'authorization_required':
      return 'Pídele al dueño que escriba su PIN.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${result.attemptsLeft} intentos. Quedó anotado en la bitácora.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos. Quedó anotado en la bitácora.';
    case 'stale':
      return 'Este producto cambió mientras lo veías, así que no se guardó nada. Ya cargué cómo está ahora: revisa el costo y vuelve a oprimir Listo.';
    case 'not_found':
      return 'El producto ya no está en el catálogo.';
    case 'unchanged':
    case 'duplicate_code':
    case 'unit_locked':
    case 'catalog_item_gone':
      return 'No se guardó nada. Abre el producto con F10 para revisarlo.';
  }
}

function stockText(milli: number, unit: MissingCostProduct['unit']): string {
  const text = formatQuantity({ milli: Math.abs(milli), unit });
  return milli < 0 ? `−${text}` : text;
}

function suggestionText(product: MissingCostProduct): string | null {
  const { suggestion } = product;
  if (suggestion === null) {
    return null;
  }
  return `${formatUnitCost(costWithTaxE6(suggestion.costE6, product.taxRate))} c/IVA · ${formatUnitCost(suggestion.costE6)} s/IVA (${suggestion.supplierName})`;
}

/**
 * The products without cost, and the walk-through that fills it one by one (E1-76, ADR 0110). The list puts first the ones
 * sold lately, which are the ones that make the profit read higher than it is. The walk-through shows one product at a time
 * with its stock, both boxes of the cost (typing one works out the other with the VAT of the product) and the cheapest linked
 * supplier price as a suggestion. «Listo» (Enter) saves with the same request as the product panel (F10), so the PIN, the
 * audit log, the revision lock and the outbox are the ones of F10, and moves on; «Saltar» (F3) leaves the product for later;
 * «Terminar luego» (Esc) stops and keeps the rest. «Eliminar», in the list and in the walk-through, gives up a product that
 * will not be sold any more with the request of the red button of F10 (E1-62, ADR 0084, ADR 0159): it leaves the list and the
 * walk-through goes on with the next one.
 *
 * @param props.productApi the list, and the reading and saving of the product panel
 * @param props.isOwner whether the person at the register is the owner
 * @param props.startWalking whether the walk-through starts at once
 * @param props.onClose called when the person is done, with how many products got a cost or were given up
 * @returns the dialog
 */
export function MissingCostsDialog({ productApi, isOwner, startWalking = false, onClose }: MissingCostsDialogProps): ReactElement {
  const [products, setProducts] = useState<readonly MissingCostProduct[] | null>(null);
  const [walk, setWalk] = useState<Walk | null>(null);
  const [detail, setDetail] = useState<ProductPanelDetail | null>(null);
  const [boxes, setBoxes] = useState<CostBoxes>(EMPTY_COST_BOXES);
  const [pin, setPin] = useState('');
  const [savedCount, setSavedCount] = useState(0);
  const [roundSaved, setRoundSaved] = useState(0);
  const [roundSkipped, setRoundSkipped] = useState(0);
  const [retiredCount, setRetiredCount] = useState(0);
  const [roundRetired, setRoundRetired] = useState(0);
  const [retiring, setRetiring] = useState<Retiring | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const current = walk === null ? null : (walk.queue[walk.position] ?? null);
  const isFinished = walk !== null && current === null;

  /** Shows the product at a position of the walk, passing over the ones that got a cost or left the catalog meanwhile. */
  const seek = async (queue: readonly MissingCostProduct[], position: number): Promise<void> => {
    let next = position;
    while (next < queue.length) {
      const loaded = await productApi.getProductDetail(queue[next]!.productId);
      if (loaded !== null && loaded.isActive && loaded.effectiveCostE6 === null) {
        setDetail(loaded);
        break;
      }
      next += 1;
    }
    setWalk({ queue, position: next });
    setBoxes(EMPTY_COST_BOXES);
  };

  /** Starts a round that visits every product once, from the one chosen to the end and then the ones before it. */
  const startRound = async (list: readonly MissingCostProduct[], index: number): Promise<void> => {
    setRoundSaved(0);
    setRoundSkipped(0);
    setRoundRetired(0);
    setNote(null);
    await seek([...list.slice(index), ...list.slice(0, index)], 0);
  };

  const readList = async (): Promise<readonly MissingCostProduct[]> => {
    const loaded = await productApi.listMissingCosts();
    setProducts(loaded);
    return loaded;
  };

  useEffect(() => {
    run(async () => {
      const loaded = await readList();
      if (startWalking) {
        await startRound(loaded, 0);
      }
    });
    // The list is read once, when the dialog opens.
  }, []);

  const start = (index: number): void => {
    if (products !== null && products.length > 0) {
      run(() => startRound(products, index));
    }
  };

  const done = (): void => {
    if (walk === null || current === null || detail === null) {
      return;
    }
    const reading = readCostBoxes(boxes, detail.taxRate);
    if (!reading.ok) {
      setMessage(reading.message);
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      // The very request of the product panel (F10): only the cost changes, and the rest goes as the product is now.
      const result = await productApi.updateProduct({
        productId: detail.id,
        expectedRevision: detail.revision,
        name: detail.name,
        unit: detail.unit,
        taxRate: detail.taxRate,
        unitCostE6: reading.unitCostE6,
        isActive: detail.isActive,
        barcodes: detail.barcodes,
        ...(isOwner ? {} : { ownerPin: pin }),
      });
      if (result.status === 'updated') {
        setSavedCount((count) => count + 1);
        setRoundSaved((count) => count + 1);
        setNote(`Guardé el costo de «${detail.name}»: ${formatUnitCost(reading.unitCostE6)} sin IVA.`);
        await seek(walk.queue, walk.position + 1);
        return;
      }
      if (result.status === 'stale' || result.status === 'unchanged') {
        setDetail(result.product);
      }
      if (result.status === 'wrong_pin' || result.status === 'locked') {
        setPin('');
      }
      setMessage(describeRefusal(result));
    });
  };

  const skip = (): void => {
    if (walk === null || current === null) {
      return;
    }
    setRoundSkipped((count) => count + 1);
    run(async () => {
      setNote(`Saltaste «${current.name}»: sigue en la lista para después.`);
      await seek(walk.queue, walk.position + 1);
    });
  };

  /** Stops the walk-through. From a notice it closes; from the menu it goes back to the list, read again. */
  const later = (): void => {
    if (startWalking) {
      onClose(savedCount + retiredCount);
      return;
    }
    setWalk(null);
    setDetail(null);
    // Reading the list again is not an action: Esc closes the dialog meanwhile instead of being dropped.
    readList().catch(() => setMessage(LIST_FAILED));
  };

  const useSuggestion = (): void => {
    if (current?.suggestion != null && detail !== null) {
      setBoxes(costBoxesOf(current.suggestion.costE6, detail.taxRate));
      setMessage(null);
    }
  };

  const close = (): void => onClose(savedCount + retiredCount);

  /** Takes a product out of the list and of the walk, and shows the one that comes after it in the same place. */
  const dropFromReview = async (productId: string): Promise<void> => {
    setProducts((list) => list?.filter((product) => product.productId !== productId) ?? null);
    if (walk !== null) {
      await seek(
        walk.queue.filter((product) => product.productId !== productId),
        walk.position,
      );
    }
  };

  /** Asks before giving up a product of the list, read again so the question shows it as it is now. */
  const askRetire = (productId: string): void => {
    run(async () => {
      const loaded = await productApi.getProductDetail(productId);
      if (loaded === null || !loaded.isActive) {
        await dropFromReview(productId);
        setMessage('El producto ya no está en el catálogo de venta.');
        return;
      }
      setRetiring({ detail: loaded, problem: null });
    });
  };

  /** Gives the product up with the request of the red button of F10, so the PIN, the audit log and the outbox are the same. */
  const confirmRetire = (): void => {
    if (retiring === null) {
      return;
    }
    if (!isOwner && pin === '') {
      setRetiring({ ...retiring, problem: 'Pídele al dueño que escriba su PIN.' });
      return;
    }
    const { detail: asked } = retiring;
    run(async () => {
      const result = await productApi.updateProduct(retireRequestOf(asked, isOwner ? null : pin));
      if (result.status === 'updated' || result.status === 'not_found') {
        setRetiring(null);
        if (result.status === 'updated') {
          setRetiredCount((count) => count + 1);
          setRoundRetired((count) => count + 1);
          setNote(`Eliminaste «${asked.name}»: ya no sale en la venta y sus códigos quedaron libres. Sus ventas y su historial se conservan; puedes reactivarlo desde «Dados de baja» (F6 en el panel de productos).`);
        } else {
          setMessage('El producto ya no está en el catálogo.');
        }
        await dropFromReview(asked.id);
        return;
      }
      if (result.status === 'unchanged') {
        // Nothing to write: someone gave it up already.
        setRetiring(null);
        await dropFromReview(asked.id);
        return;
      }
      if (result.status === 'stale') {
        if (current?.productId === result.product.id) {
          setDetail(result.product);
        }
        setRetiring({ detail: result.product, problem: RETIRE_STALE });
        return;
      }
      if (result.status === 'wrong_pin' || result.status === 'locked') {
        setPin('');
        setRetiring({ ...retiring, problem: describeRefusal(result) });
        return;
      }
      setRetiring(null);
      setMessage(describeRefusal(result));
    });
  };

  useWindowKeys(
    walk === null
      ? { Enter: products !== null && products.length > 0 ? () => start(0) : undefined, Escape: close }
      : isFinished
        ? { Enter: later, Escape: later }
        : { Enter: done, Escape: later, F3: skip, F4: current?.suggestion == null ? undefined : useSuggestion },
    // While the question to give a product up is open, Enter and Esc belong to it.
    isBusy || retiring !== null,
  );

  return (
    <ModalDialog titleId="missing-costs-title" className="cash missing-costs">
      <h2 id="missing-costs-title">Productos sin costo</h2>
      {walk === null ? (
        <ListView products={products} isBusy={isBusy} onStart={start} onRetire={askRetire} onClose={close} />
      ) : isFinished ? (
        <section aria-label="Fin del recorrido">
          <p className="notice notice-info" role="status">
            Terminaste esta vuelta: guardaste {roundSaved} costo(s){roundRetired > 0 ? `, saltaste ${roundSkipped} y eliminaste ${roundRetired}` : ` y saltaste ${roundSkipped}`}. Los productos que saltaste siguen en la lista.
          </p>
          <div className="payment-actions">
            <button type="button" className="button button-primary" onClick={later}>
              {startWalking ? 'Cerrar' : 'Volver a la lista'} <kbd>Enter</kbd>
            </button>
          </div>
        </section>
      ) : (
        current !== null &&
        detail !== null && (
          <section aria-label="Colocar costo" className="missing-cost-walk">
            <p className="missing-cost-progress" role="status" aria-label="Avance">
              {walk.position + 1} de {walk.queue.length}
            </p>
            <h3 className="missing-cost-name">{detail.name}</h3>
            <p>
              Existencia: <strong>{stockText(detail.stockMilli, detail.unit)}</strong> · {formatTaxLabel(detail.taxRate)}
            </p>
            <div className="product-form-row">
              <CostBox label="Costo c/IVA" value={boxes.withVat} autoFocus onChange={(text) => setBoxes(typeCostWithVat(text, detail.taxRate))} />
              <CostBox label="Costo s/IVA" value={boxes.withoutVat} onChange={(text) => setBoxes(typeCostWithoutVat(text, detail.taxRate))} />
            </div>
            {current.suggestion !== null && (
              <p className="missing-cost-suggestion">
                Lista del proveedor: {suggestionText(current)}
                {' · '}
                <button type="button" className="button button-small" disabled={isBusy} onClick={useSuggestion}>
                  Usar este costo <kbd>F4</kbd>
                </button>
              </p>
            )}
            {!isOwner && (
              <label className="payment-field">
                <span>PIN del dueño</span>
                <input aria-label="PIN del dueño" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(event) => setPin(keepNumeric(event.target.value, 'integer'))} />
                <small>Guardar un costo lo autoriza el dueño. Escríbelo una vez para toda la vuelta.</small>
              </label>
            )}
            <div className="payment-actions">
              <button type="button" className="button button-later" disabled={isBusy} onClick={later}>
                Terminar luego <kbd>Esc</kbd>
              </button>
              <button type="button" className="button button-danger" disabled={isBusy} onClick={() => setRetiring({ detail, problem: null })}>
                Eliminar
              </button>
              <button type="button" className="button" disabled={isBusy} onClick={skip}>
                Saltar <kbd>F3</kbd>
              </button>
              <button type="button" className="button button-good" disabled={isBusy} onClick={done}>
                Listo <kbd>Enter</kbd>
              </button>
            </div>
          </section>
        )
      )}
      {note !== null && (
        <p className="notice notice-info" role="note">
          {note}
        </p>
      )}
      <Message text={message} />
      {retiring !== null && (
        <RetireMissingCostDialog
          detail={retiring.detail}
          isOwner={isOwner}
          pin={pin}
          onPinChange={setPin}
          problem={retiring.problem}
          onConfirm={confirmRetire}
          onCancel={() => setRetiring(null)}
        />
      )}
    </ModalDialog>
  );
}

interface CostBoxProps {
  readonly label: string;
  readonly value: string;
  readonly autoFocus?: boolean;
  readonly onChange: (text: string) => void;
}

/** One box of the cost. Enter is left to the window, where it means «Listo». */
function CostBox({ label, value, autoFocus = false, onChange }: CostBoxProps): ReactElement {
  return (
    <label className="payment-field">
      <span>{label}</span>
      <input
        aria-label={label}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        maxLength={16}
        value={value}
        onChange={(event) => onChange(keepNumeric(event.target.value, 'decimal'))}
      />
    </label>
  );
}

interface ListViewProps {
  readonly products: readonly MissingCostProduct[] | null;
  readonly isBusy: boolean;
  readonly onStart: (index: number) => void;
  readonly onRetire: (productId: string) => void;
  readonly onClose: () => void;
}

/** Every product without cost in the order the walk-through visits them, with a button to start from any of them and one to give it up. */
function ListView({ products, isBusy, onStart, onRetire, onClose }: ListViewProps): ReactElement {
  if (products === null) {
    return <p role="status">Buscando los productos sin costo…</p>;
  }
  return (
    <>
      {products.length === 0 ? (
        <p className="notice notice-info" role="status">
          Todos tus productos activos tienen costo. La utilidad del Resumen ya cuenta el costo de todo lo vendido.
        </p>
      ) : (
        <>
          <p>
            Hay <strong>{products.length}</strong> producto(s) sin costo. Mientras no lo tengan, su venta cuenta pero su costo no, así que la utilidad sale más alta de lo real.
            Primero van los que se vendieron en los últimos 90 días, luego los que tienen existencia.
          </p>
          <div className="missing-costs-table">
            <table className="dashboard-table" aria-label="Productos sin costo">
              <thead>
                <tr>
                  <th scope="col" className="left">
                    Producto
                  </th>
                  <th scope="col">Existencia</th>
                  <th scope="col">Ventas 90 días</th>
                  <th scope="col">Lista del proveedor</th>
                  <th scope="col">
                    <span className="visually-hidden">Acción</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {products.slice(0, LISTED_LIMIT).map((product, index) => (
                  <tr key={product.productId}>
                    <th scope="row" className="left">
                      {product.name}
                    </th>
                    <td>{stockText(product.stockMilli, product.unit)}</td>
                    <td>{product.recentSaleCount}</td>
                    <td>{suggestionText(product) ?? '—'}</td>
                    <td>
                      <button type="button" className="button button-small" disabled={isBusy} aria-label={`Colocar costo a ${product.name}`} onClick={() => onStart(index)}>
                        Colocar costo
                      </button>{' '}
                      <button type="button" className="button button-small button-danger" disabled={isBusy} aria-label={`Eliminar ${product.name}`} onClick={() => onRetire(product.productId)}>
                        Eliminar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {products.length > LISTED_LIMIT && <p className="kpi-detail">Se muestran los primeros {LISTED_LIMIT}; el recorrido pasa por los {products.length}.</p>}
        </>
      )}
      <div className="payment-actions">
        <button type="button" className="button" onClick={onClose}>
          Volver <kbd>Esc</kbd>
        </button>
        {products.length > 0 && (
          <button type="button" className="button button-primary" disabled={isBusy} onClick={() => onStart(0)}>
            Empezar <kbd>Enter</kbd>
          </button>
        )}
      </div>
    </>
  );
}
