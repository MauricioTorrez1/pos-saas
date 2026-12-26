import { formatCents, formatUnitPriceE4 } from '@pos-saas/money';
import { memo, useEffect, useRef, type ReactElement, type ReactNode } from 'react';

import { formatQuantity } from './format';
import { modifiersE4 } from '../../shared/composition';
import { isFractionalPackaging, packagingCountLabel, priceEachE4 } from '../../shared/packaging';
import { lineKeyOf, type SaleLine } from './sale-state';

interface SaleLineRowProps {
  readonly line: SaleLine;
  readonly isSelected: boolean;
  readonly onSelect: (lineKey: string) => void;
  /** Something more about the line, such as the lot it is taken from (F4-16). Null for a plain product, which keeps the memo. */
  readonly note?: ReactNode;
}

/** Memoized because the lines that did not change keep their identity: adding a product redraws one row, not all. */
const SaleLineRow = memo(function SaleLineRow({ line, isSelected, onSelect, note = null }: SaleLineRowProps): ReactElement {
  const rowRef = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (isSelected) {
      rowRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [isSelected]);

  return (
    <tr ref={rowRef} aria-current={isSelected ? 'true' : undefined} onClick={() => onSelect(lineKeyOf(line))}>
      <td className="line-name">
        {line.product.name}
        {note}
        {line.modifiers?.map((modifier) => (
          <small key={modifier.optionId} className="line-modifier">
            + {modifier.optionName}
            {modifier.priceCents > 0 && ` ${formatCents(modifier.priceCents)}`}
          </small>
        ))}
        {line.promotion?.promotions.map((promotion) => (
          <small key={promotion.ruleId} className="line-promotion">
            {promotion.ruleName}: ahorras {formatCents(promotion.discountCents)}
          </small>
        ))}
      </td>
      <td className="line-number">
        {line.packaging === undefined ? (
          formatQuantity(line.quantity)
        ) : (
          <>
            {packagingCountLabel(line.packaging, line.quantity.milli)} <small className="line-packaging-units">({formatQuantity(line.quantity)})</small>
          </>
        )}
      </td>
      <td className="line-number">
        {formatUnitPriceE4(line.product.unitPriceE4 + modifiersE4(line.modifiers))}
        {line.packaging !== undefined && isFractionalPackaging(line.packaging, line.quantity.unit) && (
          <small className="line-list-price">c/u {formatUnitPriceE4(priceEachE4(line.product.unitPriceE4, line.packaging.unitsMilli))}</small>
        )}
        {line.catalogPriceE4 !== undefined && (
          <small className="line-override" title={`Precio del catálogo: ${formatUnitPriceE4(line.catalogPriceE4)}`}>
            solo esta venta
          </small>
        )}
        {line.catalogPriceE4 === undefined && line.publicPriceE4 !== undefined && (
          <small className="line-list-price" aria-label={`Precio público ${formatUnitPriceE4(line.publicPriceE4)}`}>
            público {formatUnitPriceE4(line.publicPriceE4)}
          </small>
        )}
      </td>
      <td className="line-number line-amount">
        {formatCents(line.totals.totalCents)}
        {line.promotion !== undefined && line.promotion.promotions.length > 0 && (
          <small className="line-list-price" aria-label={`Antes ${formatCents(line.promotion.baseAmountCents)}`}>
            antes {formatCents(line.promotion.baseAmountCents)}
          </small>
        )}
      </td>
    </tr>
  );
});

interface SaleLinesProps {
  readonly lines: readonly SaleLine[];
  readonly selectedLineKey: string | null;
  readonly onSelect: (lineKey: string) => void;
  /** Gives the note of a line, such as its lot, or null. */
  readonly noteOf?: (line: SaleLine) => ReactNode;
}

/**
 * The products of the sale.
 *
 * @param props.lines the lines, in the order they were added
 * @param props.selectedLineKey the line that the keys act on
 * @param props.onSelect called when a line is clicked
 * @param props.noteOf gives the note of a line
 * @returns the table, or an invitation to start when the sale is empty
 */
export function SaleLines({ lines, selectedLineKey, onSelect, noteOf }: SaleLinesProps): ReactElement {
  if (lines.length === 0) {
    return (
      <div className="sale-empty">
        <p className="sale-empty-title">Aún no hay productos en esta venta</p>
        <p>Escanea un código de barras o escribe el nombre para empezar.</p>
      </div>
    );
  }
  return (
    <div className="sale-lines">
      <table>
        <thead>
          <tr>
            <th scope="col">Producto</th>
            <th scope="col" className="line-number">
              Cantidad
            </th>
            <th scope="col" className="line-number">
              Precio
            </th>
            <th scope="col" className="line-number">
              Importe
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <SaleLineRow key={lineKeyOf(line)} line={line} isSelected={lineKeyOf(line) === selectedLineKey} onSelect={onSelect} note={noteOf?.(line) ?? null} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
