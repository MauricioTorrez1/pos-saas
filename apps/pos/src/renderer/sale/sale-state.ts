import { lineTotals, MoneyError, quantityOf, saleTotals, type LineTotals, type Quantity, type SaleTotals } from '@pos-saas/money';

import { modifiersE4, type SaleModifier } from '../../shared/composition';
import type { TableSaleLine } from '../../shared/dining';
import type { SalePackaging } from '../../shared/packaging';
import type { CatalogProduct } from '../../shared/pos-api';
import type { LinePromotion } from '../../shared/promotions';

const MILLI_PER_UNIT = 1000;

/** The message a cashier sees when a line would pass the largest amount the register can handle. */
export const AMOUNT_TOO_LARGE = 'El importe es demasiado grande para esta venta. Revisa la cantidad.';

/** One product of the sale. */
export interface SaleLine {
  readonly product: CatalogProduct;
  readonly quantity: Quantity;
  readonly totals: LineTotals;
  /**
   * The price of the catalog, kept only when this line is charged at another price for this sale. The price charged is
   * the one of `product`, and the catalog itself does not change.
   */
  readonly catalogPriceE4?: number;
  /** The public price, kept only when the line is charged at the price list of a club member (F2-06). */
  readonly publicPriceE4?: number;
  /**
   * The package the line is sold in (E1-71). The quantity is still in the base unit, in whole packages, and `product`
   * carries the price per base unit of the package. A product sold by the piece and by the package has two lines.
   */
  readonly packaging?: SalePackaging;
  /**
   * What the promotions took off the line (F3-14, ADR 0144), set only on the screen by `promoteSale`, never by the
   * reducer: `totals` is then the amount after them.
   */
  readonly promotion?: LinePromotion;
  /**
   * The options the customer chose, such as a topping (F4-14, ADR 0152). `product` keeps the price of the product alone,
   * and `totals` adds what the options cost per unit. The same product with other options is a line of its own.
   */
  readonly modifiers?: readonly SaleModifier[];
}

/**
 * Tells two lines of the same product apart: the base unit and each packaging are lines of their own (E1-71), and so is
 * each choice of options (F4-14).
 *
 * @param line the line
 * @returns the id of the product, or the id of the product and of its packaging
 */
export function lineKeyOf(line: Pick<SaleLine, 'product' | 'packaging' | 'modifiers'>): string {
  const base = line.packaging === undefined ? line.product.id : `${line.product.id}#${line.packaging.id}`;
  if (line.modifiers === undefined || line.modifiers.length === 0) {
    return base;
  }
  return `${base}+${line.modifiers.map((modifier) => modifier.optionId).sort().join('+')}`;
}

/** The price list of the customer of the sale: the products whose price differs from the public one (F2-06). */
export interface SaleListPrices {
  readonly name: string;
  readonly prices: Readonly<Record<string, number>>;
}

/** The sale being rung up. */
export interface SaleState {
  /** One per product, in the order they were first added. */
  readonly lines: readonly SaleLine[];
  /** The line the arrow keys, + and −, and Delete act on, by its `lineKeyOf`. */
  readonly selectedLineKey: string | null;
  readonly totals: SaleTotals;
  /** Why the last change could not be made, if it could not. */
  readonly problem: string | null;
  /** The price list of the customer, or null when everything is at the public price. */
  readonly listPrices?: SaleListPrices | null;
}

/** What can happen to the sale. */
export type SaleAction =
  | {
      readonly type: 'add-product';
      /** The product, with the price per base unit of its packaging when it comes in one. */
      readonly product: CatalogProduct;
      readonly quantityMilli?: number;
      /** The package it is sold in (E1-71); the quantity is then whole packages in the base unit. */
      readonly packaging?: SalePackaging;
      /** The options chosen for it (F4-14); absent or empty for none. */
      readonly modifiers?: readonly SaleModifier[];
    }
  | { readonly type: 'change-quantity'; readonly units: 1 | -1 }
  /** Sets the quantity of the selected line to what the cashier typed (E1-72). */
  | { readonly type: 'set-quantity'; readonly quantityMilli: number }
  | { readonly type: 'remove-selected' }
  /** Charges the selected line at another price, for this sale only. The price of the catalog puts it back. */
  | { readonly type: 'set-line-price'; readonly unitPriceE4: number }
  /** Replaces the sale with the products of a quote (F2-07), each at the price it is charged at. */
  | { readonly type: 'load-quote'; readonly lines: readonly QuoteSaleLine[] }
  /** Replaces the sale with the lines of the check of a table (F4-19), with their options, at today's prices. */
  | { readonly type: 'load-table'; readonly lines: readonly TableSaleLine[] }
  /** Adds prices of the list of the customer and charges every line at them; null puts every line back at its public price. */
  | { readonly type: 'set-list-prices'; readonly listPrices: SaleListPrices | null }
  | { readonly type: 'clear' }
  | { readonly type: 'move-selection'; readonly offset: 1 | -1 }
  | { readonly type: 'select'; readonly lineKey: string };

/** A product of a quote going onto the sale. */
export interface QuoteSaleLine {
  /** The product as the catalog has it today. */
  readonly product: CatalogProduct;
  readonly quantityMilli: number;
  /** The price it is charged at: the quoted one while the quote is valid. Another price than today's is for this sale only. */
  readonly chargedPriceE4: number;
}

/** A sale with nothing in it yet. */
export const EMPTY_SALE: SaleState = {
  lines: [],
  selectedLineKey: null,
  totals: saleTotals([]),
  problem: null,
};

/**
 * Applies a change to the sale. Lines that do not change keep their identity, so the screen only redraws the one that
 * did.
 *
 * @param sale the sale as it is
 * @param action what happened
 * @returns the sale after the change. A change that would pass the largest amount leaves the lines as they were and
 * sets `problem`.
 */
export function saleReducer(sale: SaleState, action: SaleAction): SaleState {
  switch (action.type) {
    case 'add-product':
      return addProduct(sale, action.product, action.quantityMilli ?? action.packaging?.unitsMilli ?? MILLI_PER_UNIT, action.packaging, action.modifiers);
    case 'change-quantity':
      return changeSelectedQuantity(sale, action.units);
    case 'set-quantity':
      return setSelectedQuantity(sale, action.quantityMilli);
    case 'remove-selected':
      return removeSelected(sale);
    case 'set-line-price':
      return setSelectedPrice(sale, action.unitPriceE4);
    case 'load-quote':
      return withLines(EMPTY_SALE, action.lines[0]?.product.id ?? null, () =>
        action.lines.map(({ product, quantityMilli, chargedPriceE4 }) =>
          buildLine({ ...product, unitPriceE4: chargedPriceE4 }, quantityMilli, chargedPriceE4 === product.unitPriceE4 ? undefined : product.unitPriceE4),
        ),
      );
    case 'load-table':
      return action.lines.reduce(
        (loaded, line) => addProduct(loaded, line.product, line.quantityMilli, undefined, line.modifiers),
        EMPTY_SALE,
      );
    case 'set-list-prices':
      return setListPrices(sale, action.listPrices);
    case 'clear':
      return EMPTY_SALE;
    case 'move-selection':
      return moveSelection(sale, action.offset);
    case 'select':
      return { ...sale, selectedLineKey: action.lineKey, problem: null };
  }
}

function addProduct(
  sale: SaleState,
  product: CatalogProduct,
  milli: number,
  packaging: SalePackaging | undefined,
  modifiers: readonly SaleModifier[] | undefined,
): SaleState {
  const chosen = modifiers === undefined || modifiers.length === 0 ? undefined : modifiers;
  const key = lineKeyOf({ product, packaging, modifiers: chosen });
  const existing = sale.lines.find((line) => lineKeyOf(line) === key);
  return withLines(sale, key, () =>
    existing === undefined
      ? [...sale.lines, atListPrice(withPackaging(buildLine(product, milli, undefined, chosen), packaging), sale.listPrices ?? null)]
      : replaceLine(sale.lines, existing, existing.quantity.milli + milli),
  );
}

function withPackaging(line: SaleLine, packaging: SalePackaging | undefined): SaleLine {
  return packaging === undefined ? line : { ...line, packaging };
}

function setListPrices(sale: SaleState, listPrices: SaleListPrices | null): SaleState {
  const merged =
    listPrices === null ? null : { name: listPrices.name, prices: { ...(sale.listPrices?.prices ?? {}), ...listPrices.prices } };
  const next = withLines(sale, sale.selectedLineKey, () => sale.lines.map((line) => atListPrice(line, merged)));
  return { ...next, listPrices: merged };
}

/**
 * Charges a line at the price of the list, or puts it back at its public price. A line whose price the cashier typed keeps
 * it: that price is for this sale only and wins.
 */
function atListPrice(line: SaleLine, listPrices: SaleListPrices | null): SaleLine {
  // A package with its own price is already a special price for the whole package (E1-71).
  if (line.catalogPriceE4 !== undefined || line.packaging?.hasOwnPrice === true) {
    return line;
  }
  const publicPriceE4 = line.publicPriceE4 ?? line.product.unitPriceE4;
  const listPriceE4 = listPrices?.prices[line.product.id];
  if (listPriceE4 === undefined || listPriceE4 === publicPriceE4) {
    return line.publicPriceE4 === undefined
      ? line
      : withPackaging(buildLine({ ...line.product, unitPriceE4: publicPriceE4 }, line.quantity.milli, undefined, line.modifiers), line.packaging);
  }
  if (listPriceE4 === line.product.unitPriceE4) {
    return line;
  }
  return { ...withPackaging(buildLine({ ...line.product, unitPriceE4: listPriceE4 }, line.quantity.milli, undefined, line.modifiers), line.packaging), publicPriceE4 };
}

function changeSelectedQuantity(sale: SaleState, units: 1 | -1): SaleState {
  const selected = selectedLine(sale);
  if (selected === undefined) {
    return sale;
  }
  // A line of a package moves one package at a time (E1-71).
  const step = selected.packaging?.unitsMilli ?? MILLI_PER_UNIT;
  const milli = selected.quantity.milli + units * step;
  // Going below one unit would be a removal, and that takes its own key so it cannot happen by accident.
  if (milli < step) {
    return sale;
  }
  return withLines(sale, lineKeyOf(selected), () => replaceLine(sale.lines, selected, milli));
}

function setSelectedQuantity(sale: SaleState, milli: number): SaleState {
  const selected = selectedLine(sale);
  // Zero would be a removal, and that takes its own key so it cannot happen by accident.
  if (selected === undefined || milli <= 0 || (selected.packaging !== undefined && milli % selected.packaging.unitsMilli !== 0)) {
    return sale;
  }
  return withLines(sale, lineKeyOf(selected), () => replaceLine(sale.lines, selected, milli));
}

function setSelectedPrice(sale: SaleState, unitPriceE4: number): SaleState {
  const selected = selectedLine(sale);
  if (selected === undefined) {
    return sale;
  }
  const catalogPriceE4 = selected.catalogPriceE4 ?? selected.product.unitPriceE4;
  return withLines(sale, lineKeyOf(selected), () =>
    sale.lines.map((line) =>
      line === selected
        ? {
            ...buildLine({ ...selected.product, unitPriceE4 }, selected.quantity.milli, unitPriceE4 === catalogPriceE4 ? undefined : catalogPriceE4, selected.modifiers),
            ...(selected.publicPriceE4 === undefined ? {} : { publicPriceE4: selected.publicPriceE4 }),
            ...(selected.packaging === undefined ? {} : { packaging: selected.packaging }),
          }
        : line,
    ),
  );
}

function removeSelected(sale: SaleState): SaleState {
  const selected = selectedLine(sale);
  if (selected === undefined) {
    return sale;
  }
  const position = sale.lines.indexOf(selected);
  const lines = sale.lines.filter((line) => line !== selected);
  const nextSelected = lines[Math.min(position, lines.length - 1)];
  return withLines(sale, nextSelected === undefined ? null : lineKeyOf(nextSelected), () => lines);
}

function moveSelection(sale: SaleState, offset: 1 | -1): SaleState {
  if (sale.lines.length === 0) {
    return sale;
  }
  const selected = selectedLine(sale);
  const position = selected === undefined ? sale.lines.length : sale.lines.indexOf(selected);
  const nextPosition = Math.max(0, Math.min(position + offset, sale.lines.length - 1));
  return { ...sale, selectedLineKey: lineKeyOf(sale.lines[nextPosition]!), problem: null };
}

function selectedLine(sale: SaleState): SaleLine | undefined {
  return sale.lines.find((line) => lineKeyOf(line) === sale.selectedLineKey);
}

function buildLine(product: CatalogProduct, milli: number, catalogPriceE4?: number, modifiers?: readonly SaleModifier[]): SaleLine {
  const quantity = quantityOf(milli, product.unit);
  return {
    product,
    quantity,
    // The options add their price to each unit (ADR 0152).
    totals: lineTotals(product.unitPriceE4 + modifiersE4(modifiers), quantity, product.taxRate),
    ...(catalogPriceE4 === undefined ? {} : { catalogPriceE4 }),
    ...(modifiers === undefined ? {} : { modifiers }),
  };
}

function replaceLine(lines: readonly SaleLine[], line: SaleLine, milli: number): SaleLine[] {
  return lines.map((current) =>
    current === line
      ? {
          ...withPackaging(buildLine(line.product, milli, line.catalogPriceE4, line.modifiers), line.packaging),
          ...(line.publicPriceE4 === undefined ? {} : { publicPriceE4: line.publicPriceE4 }),
        }
      : current,
  );
}

/** The line and the sale are recalculated together, so a change that overflows either one leaves both untouched. */
function withLines(sale: SaleState, selectedLineKey: string | null, buildLines: () => readonly SaleLine[]): SaleState {
  try {
    const lines = buildLines();
    return { ...sale, lines, selectedLineKey, totals: saleTotals(lines.map((line) => line.totals)), problem: null };
  } catch (error) {
    if (error instanceof MoneyError) {
      return { ...sale, problem: AMOUNT_TOO_LARGE };
    }
    throw error;
  }
}
