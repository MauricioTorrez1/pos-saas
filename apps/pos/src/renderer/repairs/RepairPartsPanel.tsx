import { formatUnitPriceE4 } from '@pos-saas/money';
import { useRef, useState, type KeyboardEvent, type ReactElement } from 'react';

import type { CatalogProduct, PosApi } from '../../shared/pos-api';
import { partTotals, PART_STATUSES, type RepairOrder, type RepairsApi, type UseRepairPartResult } from '../../shared/repairs';
import { formatQuantity, unitLabel } from '../sale/format';
import { readQuantity } from '../sale/quantity-entry';
import { Field, Message, useAction } from '../ui/form-parts';

/** The most products the search shows at once. */
const SEARCH_LIMIT = 8;
const MAX_LOOKUP_TEXT_LENGTH = 100;

interface RepairPartsPanelProps {
  readonly order: RepairOrder;
  readonly posApi: Pick<PosApi, 'findProductByCode' | 'searchProducts'>;
  readonly repairsApi: Pick<RepairsApi, 'usePart'>;
  readonly onChanged: (order: RepairOrder, text: string) => void;
}

/**
 * The spare parts of a repair (F2-22, ADR 0135): what went into the device, and while it is being repaired, a search to add
 * one by code or name and a button to put one back on the shelf. Each part takes its stock out of the inventory.
 *
 * @param props.order the order, whole
 * @param props.posApi the catalog, to find the part
 * @param props.repairsApi the bridge of the repairs
 * @param props.onChanged receives the order once a part was recorded, with a line that says what happened
 * @returns the section, or nothing when the order has no parts and can not take any
 */
export function RepairPartsPanel({ order, posApi, repairsApi, onChanged }: RepairPartsPanelProps): ReactElement | null {
  const [results, setResults] = useState<readonly CatalogProduct[]>([]);
  const [chosen, setChosen] = useState<CatalogProduct | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const lookupRef = useRef<HTMLInputElement>(null);
  const { isBusy, message, setMessage, run } = useAction();
  const canUse = PART_STATUSES.includes(order.status);
  const totals = partTotals(order.parts);

  if (!canUse && totals.length === 0) {
    return null;
  }

  const choose = (product: CatalogProduct): void => {
    setChosen(product);
    setResults([]);
    setQuantity('1');
    setMessage(null);
  };

  const lookUp = (): void =>
    run(async () => {
      const text = lookupRef.current?.value.trim() ?? '';
      if (text === '') {
        return;
      }
      const byCode = await posApi.findProductByCode(text);
      if (byCode !== null) {
        choose(byCode);
        return;
      }
      const found = await posApi.searchProducts(text);
      setResults(found.slice(0, SEARCH_LIMIT));
      setMessage(found.length === 0 ? `No encontramos «${text}». Revisa el código o busca por nombre.` : null);
    });

  const handleLookupKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      lookUp();
    }
  };

  const record = (productId: string, quantityMilli: number, done: string): void =>
    run(async () => {
      const result = await repairsApi.usePart({ orderId: order.id, idempotencyKey, productId, quantityMilli });
      setIdempotencyKey(crypto.randomUUID());
      const problem = partProblem(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      if (result.status === 'recorded') {
        setChosen(null);
        if (lookupRef.current !== null) {
          lookupRef.current.value = '';
        }
        onChanged(result.order, done);
      }
    });

  const addChosen = (): void => {
    if (chosen === null) {
      return;
    }
    const reading = readQuantity(quantity, chosen);
    if (reading.status !== 'ok') {
      setMessage(reading.status === 'invalid' ? reading.message : 'Escribe cuánto se usó.');
      return;
    }
    record(chosen.id, reading.quantity.milli, `Se agregó ${formatQuantity(reading.quantity)} de ${chosen.name} y salió del inventario.`);
  };

  return (
    <section className="repair-parts" aria-label="Refacciones">
      <h4>Refacciones</h4>
      {totals.length === 0 ? (
        <p className="empty-state">Todavía no se usa ninguna refacción.</p>
      ) : (
        <table className="order-lines">
          <thead>
            <tr>
              <th scope="col">Refacción</th>
              <th scope="col">Cantidad</th>
              <th scope="col">Precio</th>
              {canUse && <th scope="col">Acción</th>}
            </tr>
          </thead>
          <tbody>
            {totals.map((part) => (
              <tr key={part.productId}>
                <td>{part.productName}</td>
                <td>{formatQuantity({ milli: part.quantityMilli, unit: part.unit })}</td>
                <td>
                  {formatUnitPriceE4(part.unitPriceE4)} / {unitLabel(part.unit)}
                </td>
                {canUse && (
                  <td>
                    <button
                      type="button"
                      className="button"
                      disabled={isBusy}
                      onClick={() => record(part.productId, -part.quantityMilli, `${part.productName} regresó al inventario.`)}
                      aria-label={`Regresar ${part.productName} al inventario`}
                    >
                      Regresar al inventario
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canUse && (
        <>
          <label className="payment-field">
            <span>Agregar refacción</span>
            <input
              ref={lookupRef}
              aria-label="Agregar refacción a la orden"
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_LOOKUP_TEXT_LENGTH}
              placeholder="Escanea el código o escribe el nombre y pulsa Enter"
              onKeyDown={handleLookupKey}
            />
          </label>
          {results.length > 0 && (
            <ul className="quote-results" aria-label="Refacciones encontradas">
              {results.map((product) => (
                <li key={product.id}>
                  <button type="button" className="button" onClick={() => choose(product)}>
                    {product.name} · {formatUnitPriceE4(product.unitPriceE4)} / {unitLabel(product.unit)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {chosen !== null && (
            <div className="order-actions">
              <Field label={`Cantidad de ${chosen.name} (${unitLabel(chosen.unit)})`} value={quantity} onChange={setQuantity} numeric="decimal" autoFocus maxLength={12} onEnter={addChosen} />
              <button type="button" className="button" disabled={isBusy} onClick={() => setChosen(null)}>
                No agregar
              </button>
              <button type="button" className="button button-primary" disabled={isBusy} onClick={addChosen}>
                Agregar refacción
              </button>
            </div>
          )}
        </>
      )}
      <Message text={message} />
    </section>
  );
}

/** @returns the message of a part that was not recorded, or null when it was */
function partProblem(result: UseRepairPartResult): string | null {
  switch (result.status) {
    case 'recorded':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Esa orden ya no existe.';
  }
}
