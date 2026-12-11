import { lineTotals, MoneyError, quantityOf, saleTotals, type LineTotals, type Quantity, type SaleTotals } from '@pos-saas/money';

import type { CatalogProduct } from '../../shared/pos-api';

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
  /** The product the arrow keys, + and −, and Delete act on. */
  readonly selectedProductId: string | null;
  readonly totals: SaleTotals;
  /** Why the last change could not be made, if it could not. */
  readonly problem: string | null;
  /** The price list of the customer, or null when everything is at the public price. */
  readonly listPrices?: SaleListPrices | null;
}

/** What can happen to the sale. */
export type SaleAction =
  | { readonly type: 'add-product'; readonly product: CatalogProduct; readonly quantityMilli?: number }
  | { readonly type: 'change-quantity'; readonly units: 1 | -1 }
  /** Sets the quantity of the selected line to what the cashier typed (E1-72). */
  | { readonly type: 'set-quantity'; readonly quantityMilli: number }
  | { readonly type: 'remove-selected' }
  /** Charges the selected line at another price, for this sale only. The price of the catalog puts it back. */
  | { readonly type: 'set-line-price'; readonly unitPriceE4: number }
  /** Replaces the sale with the products of a quote (F2-07), each at the price it is charged at. */
  | { readonly type: 'load-quote'; readonly lines: readonly QuoteSaleLine[] }
  /** Adds prices of the list of the customer and charges every line at them; null puts every line back at its public price. */
  | { readonly type: 'set-list-prices'; readonly listPrices: SaleListPrices | null }
  | { readonly type: 'clear' }
  | { readonly type: 'move-selection'; readonly offset: 1 | -1 }
  | { readonly type: 'select'; readonly productId: string };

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
  selectedProductId: null,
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
      return addProduct(sale, action.product, action.quantityMilli ?? MILLI_PER_UNIT);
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
    case 'set-list-prices':
      return setListPrices(sale, action.listPrices);
    case 'clear':
      return EMPTY_SALE;
    case 'move-selection':
      return moveSelection(sale, action.offset);
    case 'select':
      return { ...sale, selectedProductId: action.productId, problem: null };
  }
}

function addProduct(sale: SaleState, product: CatalogProduct, milli: number): SaleState {
  const existing = sale.lines.find((line) => line.product.id === product.id);
  return withLines(sale, product.id, () =>
    existing === undefined
      ? [...sale.lines, atListPrice(buildLine(product, milli), sale.listPrices ?? null)]
      : replaceLine(sale.lines, existing, existing.quantity.milli + milli),
  );
}

function setListPrices(sale: SaleState, listPrices: SaleListPrices | null): SaleState {
  const merged =
    listPrices === null ? null : { name: listPrices.name, prices: { ...(sale.listPrices?.prices ?? {}), ...listPrices.prices } };
  const next = withLines(sale, sale.selectedProductId, () => sale.lines.map((line) => atListPrice(line, merged)));
  return { ...next, listPrices: merged };
}

/**
 * Charges a line at the price of the list, or puts it back at its public price. A line whose price the cashier typed keeps
 * it: that price is for this sale only and wins.
 */
function atListPrice(line: SaleLine, listPrices: SaleListPrices | null): SaleLine {
  if (line.catalogPriceE4 !== undefined) {
    return line;
  }
  const publicPriceE4 = line.publicPriceE4 ?? line.product.unitPriceE4;
  const listPriceE4 = listPrices?.prices[line.product.id];
  if (listPriceE4 === undefined || listPriceE4 === publicPriceE4) {
    return line.publicPriceE4 === undefined ? line : buildLine({ ...line.product, unitPriceE4: publicPriceE4 }, line.quantity.milli);
  }
  if (listPriceE4 === line.product.unitPriceE4) {
    return line;
  }
  return { ...buildLine({ ...line.product, unitPriceE4: listPriceE4 }, line.quantity.milli), publicPriceE4 };
}

function changeSelectedQuantity(sale: SaleState, units: 1 | -1): SaleState {
  const selected = selectedLine(sale);
  if (selected === undefined) {
    return sale;
  }
  const milli = selected.quantity.milli + units * MILLI_PER_UNIT;
  // Going below one unit would be a removal, and that takes its own key so it cannot happen by accident.
  if (milli < MILLI_PER_UNIT) {
    return sale;
  }
  return withLines(sale, selected.product.id, () => replaceLine(sale.lines, selected, milli));
}

function setSelectedQuantity(sale: SaleState, milli: number): SaleState {
  const selected = selectedLine(sale);
  // Zero would be a removal, and that takes its own key so it cannot happen by accident.
  if (selected === undefined || milli <= 0) {
    return sale;
  }
  return withLines(sale, selected.product.id, () => replaceLine(sale.lines, selected, milli));
}

function setSelectedPrice(sale: SaleState, unitPriceE4: number): SaleState {
  const selected = selectedLine(sale);
  if (selected === undefined) {
    return sale;
  }
  const catalogPriceE4 = selected.catalogPriceE4 ?? selected.product.unitPriceE4;
  return withLines(sale, selected.product.id, () =>
    sale.lines.map((line) =>
      line === selected
        ? {
            ...buildLine({ ...selected.product, unitPriceE4 }, selected.quantity.milli, unitPriceE4 === catalogPriceE4 ? undefined : catalogPriceE4),
            ...(selected.publicPriceE4 === undefined ? {} : { publicPriceE4: selected.publicPriceE4 }),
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
  return withLines(sale, nextSelected?.product.id ?? null, () => lines);
}

function moveSelection(sale: SaleState, offset: 1 | -1): SaleState {
  if (sale.lines.length === 0) {
    return sale;
  }
  const selected = selectedLine(sale);
  const position = selected === undefined ? sale.lines.length : sale.lines.indexOf(selected);
  const nextPosition = Math.max(0, Math.min(position + offset, sale.lines.length - 1));
  return { ...sale, selectedProductId: sale.lines[nextPosition]!.product.id, problem: null };
}

function selectedLine(sale: SaleState): SaleLine | undefined {
  return sale.lines.find((line) => line.product.id === sale.selectedProductId);
}

function buildLine(product: CatalogProduct, milli: number, catalogPriceE4?: number): SaleLine {
  const quantity = quantityOf(milli, product.unit);
  return {
    product,
    quantity,
    totals: lineTotals(product.unitPriceE4, quantity, product.taxRate),
    ...(catalogPriceE4 === undefined ? {} : { catalogPriceE4 }),
  };
}

function replaceLine(lines: readonly SaleLine[], line: SaleLine, milli: number): SaleLine[] {
  return lines.map((current) =>
    current === line
      ? { ...buildLine(line.product, milli, line.catalogPriceE4), ...(line.publicPriceE4 === undefined ? {} : { publicPriceE4: line.publicPriceE4 }) }
      : current,
  );
}

/** The line and the sale are recalculated together, so a change that overflows either one leaves both untouched. */
function withLines(sale: SaleState, selectedProductId: string | null, buildLines: () => readonly SaleLine[]): SaleState {
  try {
    const lines = buildLines();
    return { ...sale, lines, selectedProductId, totals: saleTotals(lines.map((line) => line.totals)), problem: null };
  } catch (error) {
    if (error instanceof MoneyError) {
      return { ...sale, problem: AMOUNT_TOO_LARGE };
    }
    throw error;
  }
}
