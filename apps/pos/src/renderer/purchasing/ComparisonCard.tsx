import type { ReactElement } from 'react';

import { formatUnitCost } from '../../shared/product-admin';
import { milliText, percentText, type ComparisonGroup, type ComparisonOption } from '../../shared/supplier-catalog';
import { isStaleList, savingsPerUnitE6 } from '../../shared/supplier-comparison';

interface ComparisonCardProps {
  readonly group: ComparisonGroup;
  /** Today as YYYY-MM-DD, to flag the stale lists. */
  readonly today: string;
  readonly isBusy: boolean;
  readonly onAdd: (group: ComparisonGroup) => void;
}

const DAY_FORMAT = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * Writes the title of a group: its product, else its group of equivalent products.
 *
 * @param group a comparison group
 * @returns the title
 */
export function titleOfGroup(group: ComparisonGroup): string {
  return group.productName ?? group.equivalenceName ?? 'Sin ligar a un producto';
}

function dayText(day: string): string {
  const moment = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(moment) ? day : DAY_FORMAT.format(moment);
}

function versusCheapestText(option: ComparisonOption): string {
  if (option.differenceE6 === 0) {
    return option.isCheapest ? 'Más barato' : 'Mismo precio';
  }
  return `+${formatUnitCost(option.differenceE6)}${option.differenceBp === null ? '' : ` (+${percentText(option.differenceBp)})`}`;
}

function versusCurrentText(option: ComparisonOption): string {
  if (option.versusCurrentE6 === null) {
    return '—';
  }
  if (option.versusCurrentE6 === 0) {
    return 'Igual que hoy';
  }
  const sign = option.versusCurrentE6 > 0 ? '+' : '−';
  const share = option.versusCurrentBp === null ? '' : ` (${sign}${percentText(Math.abs(option.versusCurrentBp))})`;
  return `${sign}${formatUnitCost(Math.abs(option.versusCurrentE6))}${share}`;
}

function toneOf(option: ComparisonOption): 'cheapest' | 'highest' | 'middle' {
  return option.isCheapest ? 'cheapest' : option.isMostExpensive ? 'highest' : 'middle';
}

/** Share of the widest bar, in percent, kept above a sliver so a cost of zero still shows a bar. */
function barShare(valueE6: number, maximumE6: number): number {
  return maximumE6 <= 0 ? 0 : Math.max(2, Math.round((valueE6 / maximumE6) * 1000) / 10);
}

/**
 * One product of the comparator (E1-65): a horizontal bar per supplier with its unit cost with VAT, the cheapest in green
 * with the words «Más barato», and a mark where today's cost falls. Each row says the cost with VAT and, smaller, before VAT;
 * how much more than the cheapest and than today's cost; the margin at today's sale price; and the day of its list, with
 * the stale lists flagged. It is a table, so a screen reader and the keyboard go through it row by row; the bars are
 * decoration over numbers that are also written.
 *
 * @param props.group the offers for one product
 * @param props.today today, to flag stale lists
 * @param props.isBusy whether the screen is waiting on the main process
 * @param props.onAdd puts the product in the cart with its cheapest supplier
 * @returns the card
 */
export function ComparisonCard({ group, today, isBusy, onAdd }: ComparisonCardProps): ReactElement {
  const title = titleOfGroup(group);
  const maximumE6 = Math.max(group.currentCostWithVatE6 ?? 0, ...group.options.map((option) => option.item.baseUnitCostWithVatE6));
  const savings = savingsPerUnitE6(group);
  const cheapest = group.options[0];
  const currentShare = group.currentCostWithVatE6 === null ? null : barShare(group.currentCostWithVatE6, maximumE6);

  return (
    <section className="comparison-group" aria-label={title}>
      <header className="comparison-header">
        <h3>
          {title}
          {group.equivalenceGroupId !== null && <small className="quantity-price"> · productos equivalentes{group.productName !== null && group.equivalenceName !== null ? ` («${group.equivalenceName}»)` : ''}</small>}
        </h3>
        <p className="comparison-facts">
          {group.productUnitPriceE4 !== null && <span>Vendes a {formatUnitCost(group.productUnitPriceE4 * 100)}</span>}
          {group.currentCostWithVatE6 !== null && <span>Tu costo hoy: {formatUnitCost(group.currentCostWithVatE6)} con IVA</span>}
          {savings !== null && savings > 0 && cheapest !== undefined && (
            <span className="badge">
              Conviene cambiar a {cheapest.item.supplierName}: ahorras {formatUnitCost(savings)} por unidad
            </span>
          )}
        </p>
      </header>
      <table className="comparison-table" aria-label={`Precios de ${group.productName ?? group.equivalenceName ?? 'artículos sin ligar'}`}>
        <thead>
          <tr>
            <th scope="col">Proveedor</th>
            <th scope="col" className="comparison-bar-heading">
              Costo por unidad con IVA
            </th>
            <th scope="col">Con IVA · sin IVA</th>
            <th scope="col">Contra el más barato</th>
            <th scope="col">Contra tu costo</th>
            <th scope="col">Margen</th>
            <th scope="col">Lista</th>
          </tr>
        </thead>
        <tbody>
          {group.options.map((option) => {
            const stale = isStaleList(option.item.listDate, today);
            return (
              <tr key={option.item.id} className={`comparison-row comparison-${toneOf(option)}`}>
                <th scope="row">
                  <span className="comparison-supplier">{option.item.supplierName}</span>
                  {option.isCheapest && <span className="badge comparison-best">Más barato</span>}
                  <small className="comparison-item">
                    {option.item.supplierCode} · {option.item.description}
                    {option.item.piecesFromDescription === true ? ` (${milliText(option.item.piecesPerUnitMilli)} piezas, según la descripción)` : ''}
                  </small>
                </th>
                <td className="comparison-bar-cell">
                  <span className="comparison-track" aria-hidden="true">
                    <span className="comparison-bar" style={{ width: `${String(barShare(option.item.baseUnitCostWithVatE6, maximumE6))}%` }} />
                    {currentShare !== null && <span className="comparison-current" style={{ left: `${String(currentShare)}%` }} title="Tu costo hoy" />}
                  </span>
                </td>
                <td className="order-amount">
                  <strong className="comparison-with-vat">{formatUnitCost(option.item.baseUnitCostWithVatE6)}</strong>
                  <small className="comparison-without-vat">{formatUnitCost(option.item.baseUnitCostE6)} sin IVA</small>
                </td>
                <td>{versusCheapestText(option)}</td>
                <td className={option.versusCurrentE6 !== null && option.versusCurrentE6 < 0 ? 'comparison-saves' : undefined}>{versusCurrentText(option)}</td>
                <td>{option.marginBp === null ? '—' : percentText(option.marginBp)}</td>
                <td>
                  {dayText(option.item.listDate)}
                  <small className="comparison-item">{option.item.costsIncludeVat ? 'lista con IVA' : 'lista sin IVA'}</small>
                  {stale && <span className="badge-warning">Lista vieja</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {group.currentCostWithVatE6 !== null && <p className="quantity-price">La raya oscura en las barras marca tu costo de hoy.</p>}
      {group.productId === null ? (
        <p className="quantity-price">Para pedirlos, lígalos a un producto en la lista de precios de su proveedor.</p>
      ) : (
        <button type="button" className="button" disabled={isBusy} onClick={() => onAdd(group)}>
          Agregar {group.productName}
        </button>
      )}
    </section>
  );
}
