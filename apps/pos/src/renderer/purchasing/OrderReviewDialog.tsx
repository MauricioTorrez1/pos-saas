import { formatCents, parseQuantity } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { AnswerReviewResult, OrderReviewApi, ReviewItem, ReviewSheet, ReviewSummary, SuggestionBasis } from '../../shared/order-review';
import { formatUnitCost } from '../../shared/product-admin';
import { formatFolio, type Supplier } from '../../shared/supplier-order';
import { formatQuantity, formatSaleMoment } from '../sale/format';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal, isOwnerRefusal, quantityInputText } from './order-form';

/** How each suggestion was worked out, in the words of the screen. */
const BASIS_LABELS: Readonly<Record<SuggestionBasis, string>> = {
  to_maximum: 'para llegar al máximo',
  last_order: 'lo del último pedido',
  to_double_minimum: 'el doble del mínimo',
  one_unit: 'sin mínimo ni pedidos anteriores',
};

/**
 * Where a review resumes: the first product without an answer, or the end when every one has one.
 *
 * @param items the products of the review
 * @returns the position to show
 */
export function resumeIndex(items: readonly ReviewItem[]): number {
  const index = items.findIndex((item) => item.answer === null);
  return index === -1 ? items.length : index;
}

/**
 * The supplier the review offers first for a product: the one answered before, else the main one of the product.
 *
 * @param item the product
 * @returns the supplier id, or an empty text when no supplier has the product
 */
export function defaultSupplierOf(item: ReviewItem): string {
  return item.answer?.supplierId ?? item.offers[0]?.supplierId ?? '';
}

/**
 * The quantity the review offers: the one answered before, else the suggestion.
 *
 * @param item the product
 * @returns the quantity as it is typed
 */
export function defaultQuantityOf(item: ReviewItem): string {
  return quantityInputText(item.answer?.quantityMilli ?? item.suggestedMilli, item.unit);
}

/** What to tell the person when an answer was not recorded. */
function describeFailure(result: Exclude<AnswerReviewResult, { status: 'ordered' | 'skipped' }>): string {
  switch (result.status) {
    case 'day_changed':
      return 'Ya cambió el día. Cierra la revisión y ábrela otra vez para ver la de hoy.';
    case 'product_not_found':
      return 'El producto ya no está en el catálogo.';
    case 'supplier_not_found':
      return 'Ese proveedor ya no está activo. Elige otro.';
    case 'full':
      return 'El borrador de ese proveedor ya está lleno. Envíalo o elige otro proveedor.';
    case 'stale':
      return 'El pedido cambió en otra pantalla al mismo tiempo. Vuelve a contestar.';
    default:
      return describeRefusal(result);
  }
}

interface OrderReviewDialogProps {
  readonly api: OrderReviewApi;
  /** All active suppliers, so a product can be ordered from one that has no code for it yet. */
  readonly listSuppliers: () => Promise<Supplier[]>;
  /** The owner needs no PIN; a cashier types the one of an owner to put a product on an order. */
  readonly isOwner: boolean;
  /** Opens the orders on a draft, to review and send it. */
  readonly onOpenOrder: (orderId: string) => void;
  readonly onClose: () => void;
}

/**
 * The order-day review (E1-70, ADR 0103): one low product at a time, with its stock, its minimum, what to order and from
 * whom, and two big buttons. «Sí, pedir» (Enter) puts it on the draft of that supplier; «No pedir» (Esc) goes on. The answers
 * are kept for the day, so closing it and coming back resumes where it was. «Terminar» shows the drafts to send.
 *
 * @param props.api bridge of the review
 * @param props.listSuppliers reads the active suppliers
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onOpenOrder opens a draft in the orders
 * @param props.onClose called when the review closes
 * @returns the dialog
 */
export function OrderReviewDialog({ api, listSuppliers, isOwner, onOpenOrder, onClose }: OrderReviewDialogProps): ReactElement {
  const [sheet, setSheet] = useState<ReviewSheet | null>(null);
  const [suppliers, setSuppliers] = useState<readonly Supplier[]>([]);
  const [index, setIndex] = useState(0);
  const [quantity, setQuantity] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [pin, setPin] = useState('');
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const items = sheet?.items ?? [];
  const item: ReviewItem | null = items[index] ?? null;

  const showItem = (items: readonly ReviewItem[], position: number): void => {
    setIndex(position);
    const shown = items[position];
    if (shown !== undefined) {
      setQuantity(defaultQuantityOf(shown));
      setSupplierId(defaultSupplierOf(shown));
    }
  };

  useEffect(
    () =>
      run(async () => {
        const [loaded, active] = await Promise.all([api.orderReviewSheet(), listSuppliers()]);
        setSheet(loaded);
        setSuppliers(active);
        showItem(loaded.items, resumeIndex(loaded.items));
      }),
    [],
  );

  const record = (answer: NonNullable<ReviewItem['answer']>): void => {
    if (sheet === null || item === null) {
      return;
    }
    const updated = sheet.items.map((each, position) => (position === index ? { ...each, answer } : each));
    setSheet({ ...sheet, items: updated });
    showItem(updated, index + 1);
  };

  const answerYes = (): void => {
    if (sheet === null || item === null) {
      return;
    }
    if (supplierId === '') {
      setMessage('Elige a qué proveedor se lo pides.');
      return;
    }
    let quantityMilli: number;
    try {
      quantityMilli = parseQuantity(quantity.trim(), item.unit).milli;
    } catch {
      setMessage(item.unit === 'piece' ? 'Las piezas van enteras.' : 'Escribe solo números, con hasta 3 decimales.');
      return;
    }
    if (quantityMilli <= 0) {
      setMessage('La cantidad va arriba de cero.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Para agregar al pedido, pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.answerOrderReview({
        day: sheet.day,
        productId: item.productId,
        decision: 'order',
        supplierId,
        quantityMilli,
        ...(isOwner ? {} : { ownerPin: pin }),
      });
      if (result.status === 'ordered' || result.status === 'skipped') {
        record(result.answer);
      } else {
        if (isOwnerRefusal(result)) {
          setPin('');
        }
        setMessage(describeFailure(result));
      }
    });
  };

  const answerNo = (): void => {
    if (sheet === null || item === null) {
      return;
    }
    run(async () => {
      const result = await api.answerOrderReview({
        day: sheet.day,
        productId: item.productId,
        decision: 'skip',
        supplierId: null,
        quantityMilli: null,
        ...(isOwner || pin === '' ? {} : { ownerPin: pin }),
      });
      if (result.status === 'ordered' || result.status === 'skipped') {
        record(result.answer);
      } else {
        setMessage(describeFailure(result));
      }
    });
  };

  const goBack = (): void => {
    if (index > 0) {
      setMessage(null);
      showItem(items, index - 1);
    }
  };

  const finish = (): void => {
    if (sheet === null) {
      return;
    }
    run(async () => {
      const result = await api.finishOrderReview(sheet.day);
      if (result.status === 'finished') {
        setSummary(result.summary);
      } else {
        setMessage(describeFailure(result));
      }
    });
  };

  const isReviewing = summary === null && item !== null;
  useWindowKeys(
    summary !== null
      ? { Escape: onClose }
      : {
          Enter: isReviewing ? answerYes : undefined,
          Escape: isReviewing ? answerNo : onClose,
          F2: sheet === null ? undefined : finish,
          F3: index > 0 ? goBack : undefined,
          F4: onClose,
        },
    isBusy,
  );

  const offer = item?.offers.find((each) => each.supplierId === supplierId) ?? null;
  const costWithVat = offer?.costWithVatE6 ?? item?.productCostWithVatE6 ?? null;
  const supplierOptions = item === null ? [] : supplierChoices(item, suppliers);

  return (
    <ModalDialog titleId="order-review-title" className="cash order-review">
      <h2 id="order-review-title">Revisión del día de pedido</h2>
      {summary !== null ? (
        <ReviewSummaryView summary={summary} missingItems={sheet?.missingItems ?? []} onOpenOrder={onOpenOrder} />
      ) : sheet === null ? (
        <p aria-busy="true">Buscando lo que hace falta…</p>
      ) : items.length === 0 ? (
        <p className="notice notice-info" role="status">
          No hay productos en su mínimo ni agotados. No hace falta pedir nada hoy.
        </p>
      ) : item === null ? (
        <p className="notice notice-info" role="status">
          Ya contestaste los {items.length} productos. Oprime «Terminar» para ver los pedidos que quedaron listos.
        </p>
      ) : (
        <div className="order-review-item">
          <p className="order-review-progress" aria-label="Avance">
            {index + 1} de {items.length}
          </p>
          <h3 className="order-review-name">{item.name}</h3>
          <dl className="product-summary" aria-label="Datos del producto">
            <div>
              <dt>Existencia</dt>
              <dd>{formatQuantity({ milli: item.stockMilli, unit: item.unit })}</dd>
            </div>
            <div>
              <dt>Mínimo</dt>
              <dd>{item.minimumMilli === null ? 'Sin mínimo (agotado)' : formatQuantity({ milli: item.minimumMilli, unit: item.unit })}</dd>
            </div>
            <div>
              <dt>Sugerido</dt>
              <dd>
                {formatQuantity({ milli: item.suggestedMilli, unit: item.unit })} · {BASIS_LABELS[item.suggestionBasis]}
              </dd>
            </div>
            <div>
              <dt>Costo con IVA</dt>
              <dd>{costWithVat === null ? 'Sin costo' : formatUnitCost(costWithVat)}</dd>
            </div>
            <div>
              <dt>Última venta</dt>
              <dd>{item.lastSoldAt === null ? 'Sin ventas' : formatSaleMoment(item.lastSoldAt)}</dd>
            </div>
          </dl>
          {item.answer !== null && (
            <p className="hint" role="status">
              Ya contestaste: {item.answer.decision === 'order' ? `Sí, en ${item.answer.folio === null ? 'un pedido' : formatFolio(item.answer.folio)}` : 'No pedir'}. Puedes cambiarlo.
            </p>
          )}
          <div className="order-review-fields">
            {supplierOptions.length === 0 ? (
              <p className="notice">No hay proveedores activos. Da de alta uno en Pedido → Proveedores.</p>
            ) : (
              <SelectField label="Proveedor" value={supplierId} onChange={setSupplierId} options={supplierOptions} />
            )}
            <Field label="Cantidad a pedir" numeric={item.unit === 'piece' ? 'integer' : 'decimal'} value={quantity} onChange={setQuantity} maxLength={12} autoFocus />
            {!isOwner && <Field label="PIN del dueño" numeric="integer" type="password" value={pin} onChange={setPin} maxLength={8} />}
          </div>
          <div className="order-review-answers">
            <button type="button" className="button button-primary order-review-yes" disabled={isBusy} onClick={answerYes}>
              Sí, pedir <kbd>Enter</kbd>
            </button>
            <button type="button" className="button order-review-no" disabled={isBusy} onClick={answerNo}>
              No pedir <kbd>Esc</kbd>
            </button>
          </div>
        </div>
      )}
      <Message text={message} />
      <div className="payment-actions">
        {summary === null ? (
          <>
            <button type="button" className="button" tabIndex={-1} onClick={onClose}>
              Seguir después <kbd>F4</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} disabled={index === 0 || isBusy} onClick={goBack}>
              Atrás <kbd>F3</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} disabled={sheet === null || isBusy} onClick={finish}>
              Terminar <kbd>F2</kbd>
            </button>
          </>
        ) : (
          <button type="button" className="button button-primary" tabIndex={-1} onClick={onClose}>
            Cerrar <kbd>Esc</kbd>
          </button>
        )}
      </div>
    </ModalDialog>
  );
}

/** The suppliers a product can be ordered from: those with codes for it first, then every other active one. */
function supplierChoices(item: ReviewItem, suppliers: readonly Supplier[]): { value: string; label: string }[] {
  const offered = item.offers.map((offer) => ({
    value: offer.supplierId,
    label: `${offer.supplierName}${offer.costWithVatE6 === null ? '' : ` · ${formatUnitCost(offer.costWithVatE6)} con IVA`}`,
  }));
  const others = suppliers
    .filter((supplier) => supplier.isActive && !item.offers.some((offer) => offer.supplierId === supplier.id))
    .map((supplier) => ({ value: supplier.id, label: `${supplier.name} (sin código)` }));
  const choices = [...offered, ...others];
  return choices.length === 0 ? [] : [{ value: '', label: 'Elige un proveedor' }, ...choices];
}

interface ReviewSummaryViewProps {
  readonly summary: ReviewSummary;
  readonly missingItems: ReviewSheet['missingItems'];
  readonly onOpenOrder: (orderId: string) => void;
}

/** The end of the review: the drafts to send, by supplier, and the missing items customers asked for. */
function ReviewSummaryView({ summary, missingItems, onOpenOrder }: ReviewSummaryViewProps): ReactElement {
  return (
    <div className="order-review-summary">
      <p role="status">
        Pediste {summary.ordered} · No pediste {summary.skipped}
        {summary.unanswered > 0 ? ` · Sin contestar ${summary.unanswered}` : ''}.
      </p>
      {summary.drafts.length === 0 ? (
        <p className="hint">No quedó nada por pedir hoy.</p>
      ) : (
        <table className="order-lines" aria-label="Pedidos listos para enviar">
          <thead>
            <tr>
              <th scope="col">Proveedor</th>
              <th scope="col">Folio</th>
              <th scope="col">Agregados hoy</th>
              <th scope="col">Total estimado</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {summary.drafts.map((draft) => (
              <tr key={draft.orderId}>
                <td>{draft.supplierName}</td>
                <td>{formatFolio(draft.folio)}</td>
                <td>{draft.addedToday}</td>
                <td>{formatCents(draft.totalCents)}</td>
                <td>
                  {draft.isDraft ? (
                    <button type="button" className="button" onClick={() => onOpenOrder(draft.orderId)}>
                      Revisar y enviar {formatFolio(draft.folio)}
                    </button>
                  ) : (
                    'Ya enviado'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {missingItems.length > 0 && (
        <>
          <h3>También te pidieron esta semana</h3>
          <ul aria-label="Faltantes de la bitácora">
            {missingItems.map((missing) => (
              <li key={missing.description}>
                {missing.description} · {missing.timesAsked} {missing.timesAsked === 1 ? 'vez' : 'veces'}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
