import type { Unit } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { OrderCandidate, PurchasingApi } from '../../shared/supplier-order';
import { describeRefusal, quantityInputText } from '../purchasing/order-form';
import { readTypedLevels } from '../purchasing/LevelsScreen';
import { formatQuantity, unitLabel } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';

/**
 * The label of the minimum in the unit of the product: pieces are counted, the rest are measured.
 *
 * @param unit the unit of the product
 * @returns such as «Mínimo de piezas (aviso de faltante)» or «Mínimo en kg (aviso de faltante)»
 */
export function minimumLabel(unit: Unit): string {
  return unit === 'piece' ? 'Mínimo de piezas (aviso de faltante)' : `Mínimo en ${unitLabel(unit)} (aviso de faltante)`;
}

interface ProductReorderLevelProps {
  readonly api: PurchasingApi;
  readonly productId: string;
  readonly unit: Unit;
  readonly isOwner: boolean;
  /** The PIN of an owner typed in the panel, for a cashier. */
  readonly ownerPin: string;
}

/**
 * The minimum of a product in its panel (E1-70, ADR 0102): at or below it, the product is low and the order-day review asks
 * whether to order it. It is the minimum of F2-12 and F2-16, not a second one, so the reorder report, the levels screen and
 * this field always agree. The maximum says how far a suggestion fills; a reorder point set in «Niveles» is kept.
 *
 * @param props.api bridge of the purchases
 * @param props.productId the product of the panel
 * @param props.unit its unit, so kilograms and meters take decimals and pieces do not
 * @param props.isOwner whether the person at the register is the owner
 * @param props.ownerPin the PIN of an owner, for a cashier
 * @returns the section
 */
export function ProductReorderLevel({ api, productId, unit, isOwner, ownerPin }: ProductReorderLevelProps): ReactElement {
  const [level, setLevel] = useState<OrderCandidate | null>(null);
  const [minimum, setMinimum] = useState('');
  const [maximum, setMaximum] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const show = (loaded: OrderCandidate): void => {
    setLevel(loaded);
    setMinimum(loaded.minimumMilli === null ? '' : quantityInputText(loaded.minimumMilli, unit));
    setMaximum(loaded.maximumMilli === null ? '' : quantityInputText(loaded.maximumMilli, unit));
  };

  useEffect(
    () =>
      run(async () => {
        const loaded = await api.reorderLevelOf(productId);
        if (loaded !== null) {
          show(loaded);
        }
      }),
    [productId],
  );

  const save = (): void => {
    setNote(null);
    if (level === null) {
      return;
    }
    if (minimum.trim() === '') {
      setMessage(level.minimumMilli === null ? 'Escribe el mínimo.' : 'El mínimo no se puede dejar vacío: escribe uno nuevo.');
      return;
    }
    const reorderPointMilli = level.reorderPointMilli;
    const reading = readTypedLevels(productId, unit, {
      minimum,
      reorderPoint: reorderPointMilli === null ? '' : quantityInputText(reorderPointMilli, unit),
      maximum,
    });
    if (!reading.ok) {
      setMessage(reading.problem);
      return;
    }
    if (reading.levels === null) {
      return;
    }
    if (!isOwner && ownerPin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    const levels = reading.levels;
    run(async () => {
      const result = await api.setReorderLevel({
        productId,
        minimumMilli: levels.minimumMilli,
        reorderPointMilli: levels.reorderPointMilli,
        maximumMilli: levels.maximumMilli,
        ...(isOwner ? {} : { ownerPin }),
      });
      if (result.status === 'saved') {
        show(result.candidate);
        setNote(`Listo. Con ${formatQuantity({ milli: levels.minimumMilli, unit })} o menos, el producto sale en la revisión del día de pedido.`);
      } else if (result.status === 'product_not_found') {
        setMessage('El producto ya no está en el catálogo.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  return (
    <section className="product-reorder-level" aria-label="Mínimo y máximo">
      <h3>Aviso de faltante</h3>
      <div className="product-reorder-fields">
        <Field
          label={minimumLabel(unit)}
          numeric={unit === 'piece' ? 'integer' : 'decimal'}
          value={minimum}
          onChange={(text) => {
            setMinimum(text);
            setMessage(null);
            setNote(null);
          }}
          maxLength={12}
          hint="Con esta existencia o menos, el producto cuenta como faltante."
          onEnter={save}
        />
        <Field
          label="Máximo (hasta dónde pedir, opcional)"
          numeric={unit === 'piece' ? 'integer' : 'decimal'}
          value={maximum}
          onChange={(text) => {
            setMaximum(text);
            setMessage(null);
            setNote(null);
          }}
          maxLength={12}
          onEnter={save}
        />
      </div>
      {level?.reorderPointMilli != null && <p className="hint">Punto de reorden: {formatQuantity({ milli: level.reorderPointMilli, unit })} (se cambia en Pedido → Niveles).</p>}
      {level !== null && level.minimumMilli === null && <p className="hint">Sin mínimo: solo sale en la revisión de pedido cuando se agota y se sigue vendiendo.</p>}
      <button type="button" className="button" disabled={isBusy || level === null} onClick={save}>
        Guardar mínimo
      </button>
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <Message text={message} />
    </section>
  );
}
