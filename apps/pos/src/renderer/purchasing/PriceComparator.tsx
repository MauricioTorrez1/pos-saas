import { formatCents, parseQuantity, type Unit } from '@pos-saas/money';
import { useMemo, useState, type ReactElement } from 'react';

import { businessToday } from '../../shared/prescription';
import { formatUnitCost } from '../../shared/product-admin';
import {
  MAX_CART_LINES,
  type CartLineRequest,
  type ComparisonGroup,
  type ComparisonOption,
  type ConfirmCartResult,
  type ExportCartResult,
  type SupplierCatalogApi,
} from '../../shared/supplier-catalog';
import { arrangeComparison, summarizeComparison, suppliersOf, type ComparisonSort, type ComparisonSummary } from '../../shared/supplier-comparison';
import { formatFolio, orderLineCents, MAX_ORDER_QUANTITY_MILLI } from '../../shared/supplier-order';
import { CheckField, Field, Message, SelectField, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { ComparisonCard } from './ComparisonCard';
import { describeRefusal, isOwnerRefusal } from './order-form';

/** A line of the cart as the screen keeps it. */
interface CartLine {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly quantityText: string;
  readonly itemId: string;
  readonly options: readonly ComparisonOption[];
}

interface PriceComparatorProps {
  readonly catalogApi: SupplierCatalogApi;
  readonly onBack: () => void;
  /** Today's date, for the stale lists; the clock of the register when left out. */
  readonly now?: () => Date;
}

const ALL_SUPPLIERS = 'all';

function describeWorthChanging(summary: ComparisonSummary): string {
  if (summary.withCurrentCostCount === 0) {
    return 'Sin tu costo de hoy para comparar';
  }
  return summary.worthChangingCount === 0 ? 'Ninguno sale más barato que hoy' : `${String(summary.worthChangingCount)} salen más baratos con otro proveedor`;
}

/**
 * Reads the quantity typed in a line.
 *
 * @param line the line
 * @returns the quantity in thousandths, or null when it is not a valid quantity of its unit
 */
function quantityOfLine(line: CartLine): number | null {
  try {
    const milli = parseQuantity(line.quantityText.trim(), line.unit).milli;
    return milli > 0 && milli <= MAX_ORDER_QUANTITY_MILLI ? milli : null;
  } catch {
    return null;
  }
}

function chosenOf(line: CartLine): ComparisonOption | undefined {
  return line.options.find((option) => option.item.id === line.itemId);
}

function describeProblem(result: Exclude<ConfirmCartResult | ExportCartResult, { status: 'created' | 'partial' | 'saved' | 'cancelled' | 'failed' }>): string {
  if (isOwnerRefusal(result)) {
    return describeRefusal(result);
  }
  switch (result.status) {
    case 'empty':
      return 'Agrega al menos un producto.';
    case 'item_not_found':
      return 'Una lista cambió mientras armabas el carrito. Vuelve a buscar ese producto.';
    case 'item_mismatch':
      return 'Un artículo ya no está ligado a su producto. Vuelve a buscarlo.';
    case 'bad_quantity':
      return 'Revisa las cantidades: más de cero, con hasta 3 decimales, y las piezas enteras.';
  }
}

/**
 * The price comparator (E1-52, redesigned in E1-65): typing words lists what every supplier asks for the matching products,
 * per base unit, with VAT first and before VAT second. On top, how many products, what changing supplier saves and the
 * supplier that is cheapest most often; each product is a bar chart with the cheapest in green. The owner orders by savings
 * or by name, narrows to one supplier, or to the products worth changing. "Agregar" puts a product in the cart with its
 * cheapest supplier, and the owner can switch it per line. Confirming makes one draft order per supplier; the PDF shows what
 * was chosen against the cheapest and two charts. Only the owner opens it.
 *
 * @param props.catalogApi bridge of the price lists
 * @param props.onBack called to go back to the suppliers
 * @param props.now the clock, for the stale lists
 * @returns the screen, to put inside a dialog
 */
export function PriceComparator({ catalogApi, onBack, now = () => new Date() }: PriceComparatorProps): ReactElement {
  const [text, setText] = useState('');
  const [groups, setGroups] = useState<readonly ComparisonGroup[] | null>(null);
  const [sort, setSort] = useState<ComparisonSort>('savings');
  const [supplierId, setSupplierId] = useState<string>(ALL_SUPPLIERS);
  const [onlyWorthChanging, setOnlyWorthChanging] = useState(false);
  const [cart, setCart] = useState<readonly CartLine[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const search = (): void => {
    if (text.trim() === '') {
      return;
    }
    run(async () => setGroups(await catalogApi.compareItems(text)));
  };

  const add = (group: ComparisonGroup): void => {
    // Only the items tied to the product can be ordered; an equivalent item of another supplier is compared but not ordered.
    const orderable = group.options.filter((option) => option.item.productId === group.productId);
    const cheapest = orderable[0];
    if (group.productId === null || group.productName === null || group.productUnit === null || cheapest === undefined) {
      return;
    }
    if (cart.some((line) => line.productId === group.productId)) {
      setMessage(`${group.productName} ya está en el carrito.`);
      return;
    }
    if (cart.length >= MAX_CART_LINES) {
      setMessage(`El carrito admite hasta ${MAX_CART_LINES} productos.`);
      return;
    }
    setMessage(null);
    setNote(null);
    setCart((previous) => [...previous, { productId: group.productId!, productName: group.productName!, unit: group.productUnit!, quantityText: '1', itemId: cheapest.item.id, options: orderable }]);
  };

  const change = (productId: string, patch: Partial<CartLine>): void =>
    setCart((previous) => previous.map((line) => (line.productId === productId ? { ...line, ...patch } : line)));

  const requestLines = (): CartLineRequest[] | null => {
    const lines: CartLineRequest[] = [];
    for (const line of cart) {
      const quantityMilli = quantityOfLine(line);
      if (quantityMilli === null) {
        setMessage(`Revisa la cantidad de ${line.productName}: más de cero, con hasta 3 decimales, y las piezas enteras.`);
        return null;
      }
      lines.push({ productId: line.productId, quantityMilli, itemId: line.itemId });
    }
    return lines;
  };

  const confirm = (): void => {
    const lines = requestLines();
    if (lines === null || lines.length === 0) {
      return;
    }
    run(async () => {
      const result = await catalogApi.confirmCart({ lines });
      if (result.status === 'created' || result.status === 'partial') {
        const done = new Set(result.orders.map((order) => order.supplierName));
        setCart((previous) => previous.filter((line) => !done.has(chosenOf(line)?.item.supplierName ?? '')));
        const folios = result.orders.map((order) => `${formatFolio(order.folio)} para ${order.supplierName} (${formatCents(order.totalCents)})`).join(', ');
        setNote(result.orders.length === 0 ? null : `Listo. Quedaron como borrador: ${folios}. Los ves en «Pedido al proveedor».`);
        if (result.status === 'partial') {
          setMessage(`No se pudo guardar el pedido de ${result.failedSupplier} (revisa que siga activo); sus productos siguen en el carrito.`);
        }
      } else {
        setMessage(describeProblem(result));
      }
    });
  };

  const exportPdf = (): void => {
    const lines = requestLines();
    if (lines === null || lines.length === 0) {
      return;
    }
    run(async () => {
      const result = await catalogApi.exportCartPdf({ lines });
      if (result.status === 'saved') {
        setNote(`PDF guardado en ${result.path}.`);
      } else if (result.status === 'failed') {
        setMessage(result.message);
      } else if (result.status !== 'cancelled') {
        setMessage(describeProblem(result));
      }
    });
  };

  useWindowKeys({ F2: cart.length === 0 ? undefined : confirm, F5: cart.length === 0 ? undefined : exportPdf, Escape: onBack }, isBusy);

  const today = businessToday(now());
  const summary = useMemo(() => (groups === null ? null : summarizeComparison(groups)), [groups]);
  const suppliers = useMemo(() => (groups === null ? [] : suppliersOf(groups)), [groups]);
  const shown = useMemo(
    () => (groups === null ? [] : arrangeComparison(groups, { sort, supplierId: supplierId === ALL_SUPPLIERS ? null : supplierId, onlyWorthChanging })),
    [groups, sort, supplierId, onlyWorthChanging],
  );

  let totalCents = 0;
  let totalWithoutVatCents = 0;
  let cheapestCents = 0;
  for (const line of cart) {
    const quantityMilli = quantityOfLine(line);
    const chosen = chosenOf(line);
    if (quantityMilli !== null && chosen !== undefined) {
      totalCents += orderLineCents(chosen.item.baseUnitCostWithVatE6, quantityMilli);
      totalWithoutVatCents += orderLineCents(chosen.item.baseUnitCostE6, quantityMilli);
      cheapestCents += orderLineCents(line.options[0]?.item.baseUnitCostWithVatE6 ?? chosen.item.baseUnitCostWithVatE6, quantityMilli);
    }
  }

  return (
    <>
      <h2 id="order-title">Comparar precios de proveedores</h2>
      <p>Escribe lo que buscas, como «cinta de aislar». Los precios son por unidad del producto: primero con IVA y abajo, más chico, sin IVA.</p>
      <Field label="Buscar en las listas" value={text} onChange={setText} autoFocus maxLength={100} onEnter={search} />
      {groups !== null && groups.length === 0 && <p>Ninguna lista tiene eso. Revisa la palabra o importa la lista del proveedor.</p>}
      {summary !== null && groups !== null && groups.length > 0 && (
        <>
          <dl className="kpi-grid comparison-summary" aria-label="Resumen de la comparación">
            <div className="kpi">
              <dt>Productos comparados</dt>
              <dd>
                <span className="kpi-value">{summary.productCount}</span>
                <span className="kpi-detail">{describeWorthChanging(summary)}</span>
              </dd>
            </div>
            <div className="kpi">
              <dt>Ahorro posible</dt>
              <dd>
                <span className="kpi-value comparison-saves">{summary.withCurrentCostCount === 0 ? '—' : formatUnitCost(summary.savingsWithVatE6)}</span>
                <span className="kpi-detail">con IVA, una unidad de cada producto contra tu costo de hoy</span>
              </dd>
            </div>
            <div className="kpi">
              <dt>Mejor proveedor</dt>
              <dd>
                <span className="kpi-value">{summary.bestSupplier?.supplierName ?? '—'}</span>
                <span className="kpi-detail">
                  {summary.bestSupplier === null ? 'Ningún producto tiene precios distintos' : `El más barato en ${String(summary.bestSupplier.cheapestCount)} de ${String(summary.productCount)} productos`}
                </span>
              </dd>
            </div>
          </dl>
          <div className="comparison-filters">
            <SelectField<ComparisonSort>
              label="Ordenar por"
              value={sort}
              onChange={setSort}
              options={[
                { value: 'savings', label: 'Mayor ahorro' },
                { value: 'name', label: 'Nombre' },
              ]}
            />
            <SelectField<string>
              label="Proveedor"
              value={supplierId}
              onChange={setSupplierId}
              options={[{ value: ALL_SUPPLIERS, label: 'Todos' }, ...suppliers.map((supplier) => ({ value: supplier.supplierId, label: supplier.supplierName }))]}
            />
            <CheckField label="Solo donde conviene cambiar" checked={onlyWorthChanging} onChange={setOnlyWorthChanging} />
          </div>
          {shown.length === 0 && <p>Con estos filtros no queda ningún producto.</p>}
        </>
      )}
      {shown.map((group) => (
        <ComparisonCard key={group.productId ?? group.equivalenceGroupId ?? 'unlinked'} group={group} today={today} isBusy={isBusy} onAdd={add} />
      ))}
      {cart.length > 0 && (
        <section aria-label="Carrito">
          <h3>Carrito</h3>
          <table className="order-lines" aria-label="Productos del carrito">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Cantidad</th>
                <th scope="col">Proveedor</th>
                <th scope="col">Importe con IVA</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              {cart.map((line) => {
                const quantityMilli = quantityOfLine(line);
                const chosen = chosenOf(line);
                return (
                  <tr key={line.productId}>
                    <td>{line.productName}</td>
                    <td>
                      <input
                        className="cart-input"
                        aria-label={`Cantidad de ${line.productName}`}
                        inputMode="decimal"
                        maxLength={12}
                        value={line.quantityText}
                        onChange={(event) => change(line.productId, { quantityText: event.target.value })}
                      />
                    </td>
                    <td>
                      <select className="cart-input" aria-label={`Proveedor de ${line.productName}`} value={line.itemId} onChange={(event) => change(line.productId, { itemId: event.target.value })}>
                        {line.options.map((option) => (
                          <option key={option.item.id} value={option.item.id}>
                            {option.item.supplierName} · {formatUnitCost(option.item.baseUnitCostWithVatE6)} con IVA
                            {option.isCheapest ? ' (el más barato)' : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="order-amount">
                      {quantityMilli === null || chosen === undefined ? (
                        '—'
                      ) : (
                        <>
                          <strong>{formatCents(orderLineCents(chosen.item.baseUnitCostWithVatE6, quantityMilli))}</strong>
                          <small className="comparison-without-vat">{formatCents(orderLineCents(chosen.item.baseUnitCostE6, quantityMilli))} sin IVA</small>
                        </>
                      )}
                    </td>
                    <td>
                      <button type="button" className="button" tabIndex={-1} onClick={() => setCart((previous) => previous.filter((other) => other.productId !== line.productId))}>
                        Quitar {line.productName}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p role="status" aria-label="Total del carrito">
            Total con IVA: {formatCents(totalCents)} (sin IVA: {formatCents(totalWithoutVatCents)}) · con lo más barato: {formatCents(cheapestCents)} · ahorro posible: {formatCents(totalCents - cheapestCents)}
          </p>
        </section>
      )}
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={search}>
          Buscar <kbd>Enter</kbd>
        </button>
        <button type="button" className="button" tabIndex={-1} disabled={isBusy || cart.length === 0} onClick={exportPdf}>
          PDF del pedido <kbd>F5</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy || cart.length === 0} onClick={confirm}>
          Crear pedidos <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
