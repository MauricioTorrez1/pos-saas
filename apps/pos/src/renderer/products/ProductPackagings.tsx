import { formatCents, MoneyError, parseCents, parseQuantity, type Unit } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  describePackaging,
  formatUnits,
  MAX_PACKAGING_NAME_LENGTH,
  packagingAmountCents,
  type PackagingRefusal,
  type ProductPackaging,
  type SavePackagingRequest,
} from '../../shared/packaging';
import type { ProductAdminApi } from '../../shared/product-admin';
import { unitLabel } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';
import { PieceCalibration } from './PieceCalibration';

interface ProductPackagingsProps {
  readonly api: Required<Pick<ProductAdminApi, 'listPackagings' | 'savePackaging' | 'removePackaging'>>;
  readonly productId: string;
  readonly unit: Unit;
  /** The price per unit of the product, to show what a package without its own price costs. */
  readonly unitPriceE4: number;
  readonly isOwner: boolean;
  /** The PIN of the owner a cashier typed in the panel. */
  readonly ownerPin: string;
}

/** The form of one packaging, as typed. */
interface PackagingDraft {
  readonly packagingId: string | null;
  readonly name: string;
  readonly units: string;
  readonly barcode: string;
  readonly price: string;
}

const EMPTY_DRAFT: PackagingDraft = { packagingId: null, name: '', units: '', barcode: '', price: '' };

function refusalText(result: PackagingRefusal): string {
  switch (result.status) {
    case 'authorization_required':
      return 'Pídele al dueño que escriba su PIN en el panel.';
    case 'wrong_pin':
      return `PIN incorrecto. Quedan ${String(result.attemptsLeft)} intentos.`;
    default:
      return 'Demasiados intentos con el PIN. Espera unos minutos.';
  }
}

/**
 * Reads the units and the price typed for a packaging.
 *
 * @param draft what was typed
 * @param unit the base unit of the product
 * @returns the values to send, or the problem in Spanish
 */
export function readPackagingDraft(draft: PackagingDraft, unit: Unit): { readonly unitsMilli: number; readonly packagePriceCents: number | null } | string {
  let unitsMilli: number;
  try {
    unitsMilli = parseQuantity(draft.units.trim(), unit).milli;
  } catch (error) {
    if (error instanceof MoneyError) {
      return unit === 'piece' ? 'Escribe cuántas piezas trae, entero, por ejemplo 100.' : `Escribe cuántos ${unitLabel(unit)} trae, por ejemplo 2.5.`;
    }
    throw error;
  }
  if (draft.price.trim() === '') {
    return { unitsMilli, packagePriceCents: null };
  }
  try {
    return { unitsMilli, packagePriceCents: parseCents(draft.price.trim()) };
  } catch (error) {
    if (error instanceof MoneyError) {
      return 'Escribe el precio del paquete con números, por ejemplo 45 o 45.50, o déjalo vacío.';
    }
    throw error;
  }
}

/**
 * The packagings of a product in its panel (E1-71, ADR 0106): «Paquete de 100», «Caja de 500». Each one says how many units
 * it holds, its own barcode and its own price, or none to charge its units at the price of the product; the list shows what
 * one package is really charged. Only the owner saves them, or a cashier with the PIN of the owner typed in the panel.
 *
 * @param props.api the bridge for the packagings
 * @param props.productId the product
 * @param props.unit its base unit
 * @param props.unitPriceE4 its price per unit
 * @param props.isOwner whether the owner is signed in
 * @param props.ownerPin the PIN typed in the panel
 * @returns the section
 */
export function ProductPackagings({ api, productId, unit, unitPriceE4, isOwner, ownerPin }: ProductPackagingsProps): ReactElement {
  const [packagings, setPackagings] = useState<readonly ProductPackaging[]>([]);
  const [draft, setDraft] = useState<PackagingDraft | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => {
    let isCurrent = true;
    api
      .listPackagings(productId)
      .then((list) => isCurrent && setPackagings(list))
      .catch(() => isCurrent && setMessage('No se pudieron leer las presentaciones.'));
    return () => {
      isCurrent = false;
    };
  }, [api, productId]);

  const change = (field: keyof Omit<PackagingDraft, 'packagingId'>) => (value: string) => setDraft((current) => (current === null ? current : { ...current, [field]: value }));

  const save = (): void => {
    if (draft === null) {
      return;
    }
    const read = readPackagingDraft(draft, unit);
    if (typeof read === 'string') {
      setMessage(read);
      return;
    }
    const request: SavePackagingRequest = {
      productId,
      ...(draft.packagingId === null ? {} : { packagingId: draft.packagingId }),
      name: draft.name,
      unitsMilli: read.unitsMilli,
      barcode: draft.barcode.trim() === '' ? null : draft.barcode.trim(),
      packagePriceCents: read.packagePriceCents,
      ...(isOwner ? {} : { ownerPin }),
    };
    run(async () => {
      const result = await api.savePackaging(request);
      switch (result.status) {
        case 'saved':
          setPackagings(result.packagings);
          setDraft(null);
          return;
        case 'invalid':
          setMessage(result.message);
          return;
        case 'duplicate_code':
          setMessage(`El código ${result.code} ya es de «${result.ownerName}».`);
          return;
        case 'not_found':
          setMessage('Esa presentación ya no existe. Cierra el panel y vuelve a abrirlo.');
          return;
        default:
          setMessage(refusalText(result));
      }
    });
  };

  const remove = (packaging: ProductPackaging): void => {
    run(async () => {
      const result = await api.removePackaging({ packagingId: packaging.id, ...(isOwner ? {} : { ownerPin }) });
      if (result.status === 'removed') {
        setPackagings(result.packagings);
      } else if (result.status === 'not_found') {
        setMessage('Esa presentación ya no existe.');
      } else {
        setMessage(refusalText(result));
      }
    });
  };

  return (
    <section className="product-packagings" aria-label="Presentaciones del producto">
      <h3>Presentaciones</h3>
      {packagings.length === 0 && draft === null && (
        <p className="dialog-hint">
          Se vende solo por {unitLabel(unit)}. Agrega un paquete, caja o bolsa para venderlo completo con un solo paso.
          {unit !== 'piece' && ` Para cobrarlo también por pieza, agrega «Pieza» con lo que pesa una (${unitLabel(unit)} menos de 1).`}
        </p>
      )}
      {packagings.length > 0 && (
        <ul className="product-packagings-list" aria-label="Presentaciones">
          {packagings.map((packaging) => (
            <li key={packaging.id}>
              <span>
                {describePackaging(packaging, unitLabel(unit), packagingAmountCents(packaging, unit, unitPriceE4))}
                {packaging.packagePriceCents === null ? ` (al precio por ${unitLabel(unit)})` : ''}
                {packaging.packagePriceCents !== null && packagingAmountCents(packaging, unit, unitPriceE4) !== packaging.packagePriceCents
                  ? ` (escribiste ${formatCents(packaging.packagePriceCents)}; al repartirlo entre sus unidades se cobra así)`
                  : ''}
                {packaging.barcode === null ? '' : ` · código ${packaging.barcode}`}
              </span>{' '}
              <button
                type="button"
                className="button button-warning"
                tabIndex={-1}
                disabled={isBusy}
                onClick={() =>
                  setDraft({
                    packagingId: packaging.id,
                    name: packaging.name,
                    units: formatUnits(packaging.unitsMilli),
                    barcode: packaging.barcode ?? '',
                    price: packaging.packagePriceCents === null ? '' : (packaging.packagePriceCents / 100).toFixed(2),
                  })
                }
              >
                Modificar
              </button>{' '}
              <button type="button" className="button button-danger" tabIndex={-1} disabled={isBusy} onClick={() => remove(packaging)}>
                Eliminar
              </button>
            </li>
          ))}
        </ul>
      )}
      {draft === null ? (
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={() => setDraft(EMPTY_DRAFT)}>
          Agregar presentación
        </button>
      ) : (
        <div className="product-packagings-form">
          <Field label="Nombre de la presentación" value={draft.name} onChange={change('name')} maxLength={MAX_PACKAGING_NAME_LENGTH} hint="Por ejemplo «Paquete de 100» o «Caja»" />
          <Field
            label={`Unidades que trae (${unitLabel(unit)})`}
            numeric={unit === 'piece' ? 'integer' : 'decimal'}
            value={draft.units}
            onChange={change('units')}
            {...(unit === 'piece' ? {} : { hint: `Una pieza pesa menos de 1 ${unitLabel(unit)}, por ejemplo 0.012` })}
          />
          {unit !== 'piece' && (
            <PieceCalibration
              unit={unit}
              onCalibrated={(piece) => {
                setDraft((current) => (current === null ? current : { ...current, units: formatUnits(piece.unitsMilli), name: current.name.trim() === '' ? 'Pieza' : current.name }));
                setMessage(piece.message);
              }}
            />
          )}
          <Field label="Código de barras del paquete (opcional)" value={draft.barcode} onChange={change('barcode')} />
          <Field
            label="Precio del paquete con IVA (opcional)"
            numeric="decimal"
            value={draft.price}
            onChange={change('price')}
            hint="Vacío: sus unidades al precio del producto"
          />
          <div className="product-suppliers-actions">
            <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={() => setDraft(null)}>
              Cancelar
            </button>
            <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={save}>
              Guardar presentación
            </button>
          </div>
        </div>
      )}
      <Message text={message} />
    </section>
  );
}
