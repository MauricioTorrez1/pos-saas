/**
 * Fast receiving (E1-77, ADR 0111): a panel where the owner scans what arrived from a supplier, with or without an order,
 * compares each cost with and without VAT against the invoice, keeps a draft and finishes it as the receipts of F2-13.
 */

import type { TaxRate, Unit } from '@pos-saas/money';

import { costWithTaxE6 } from './pricing';
import type { ReceiptDifference, TraceProblem } from './purchase-receipt';
import { MAX_ORDER_QUANTITY_MILLI, orderLineCents, type OwnerRefusalResult } from './supplier-order';
import type { LotEntry } from './traceability';

/** The longest text that is read as a code: anything longer is a mistake of the scanner or of the keyboard. */
export const MAX_SCAN_LENGTH = 60;

/** The most a single scan can add, so `99999*code` typed by mistake does not fill a line. */
export const MAX_SCAN_COUNT = 9_999;

/** A product as the panel shows it, with what is needed to compare its cost. */
export interface ReceivingProduct {
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly taxRate: TaxRate;
  /** The first barcode of the product, or null. */
  readonly barcode: string | null;
  /** The code this supplier gives it: the one that was scanned, else its first one, or null. */
  readonly supplierCode: string | null;
  /** The cost of the supplier's list before VAT, in millionths of a peso, or null. */
  readonly listCostE6: number | null;
  /** The last known cost of the product before VAT, in millionths of a peso, or null. */
  readonly previousCostE6: number | null;
  /** What the ledger says there is now, before this receipt, in thousandths of the unit (E1-81). */
  readonly stockMilli: number;
  /** The sale price with VAT, in ten-thousandths of a peso (E1-81). */
  readonly unitPriceE4: number;
  /** How the product is followed, so the panel asks for its lots or serials (F4-16, F4-17). Absent for a plain product. */
  readonly tracking?: 'lot' | 'serial';
}

/** A line of the panel: a product with what was ordered, what arrived before and what is arriving now. */
export interface ReceivingLine extends ReceivingProduct {
  /** What the order asked for, in thousandths of the unit; 0 when the product is not on the order. */
  readonly orderedMilli: number;
  /** What earlier receipts of the order brought. */
  readonly alreadyReceivedMilli: number;
  /** What is arriving now, in thousandths of the unit. */
  readonly quantityMilli: number;
  /** The real cost before VAT, in millionths of a peso; null until it is known. */
  readonly unitCostE6: number | null;
  /** The cost the order estimated, or null. */
  readonly orderCostE6: number | null;
  /** The lots that arrive, which add up to the quantity. */
  readonly lots?: readonly LotEntry[];
  /** The serials that arrive, one per piece. */
  readonly serials?: readonly string[];
}

/** What the panel saves of a receipt in progress. */
export interface ReceivingDraftContent {
  readonly lines: readonly ReceivingLine[];
  /** The folio of the invoice or delivery note, possibly empty. */
  readonly documentFolio: string;
  /** What the invoice says before VAT, in cents, when it was typed. */
  readonly documentSubtotalCents: number | null;
  /** What the invoice says with VAT, in cents, when it was typed. */
  readonly invoiceTotalCents: number | null;
}

/** How far finishing a draft got, so finishing again continues instead of receiving twice (ADR 0111). */
export interface ReceivingProgress {
  /** The order created for what was not on the order, once it exists. */
  readonly createdOrderId: string | null;
  /** The receipt against the chosen order, once it is recorded. */
  readonly mainReceiptId: string | null;
  /** The receipt against the created order, once it is recorded. */
  readonly extraReceiptId: string | null;
}

/** A receipt in progress, as it is stored. */
export interface ReceivingDraft extends ReceivingDraftContent {
  readonly id: string;
  readonly supplierId: string;
  readonly supplierName: string;
  /** The order being received, or null to receive without one. */
  readonly orderId: string | null;
  readonly orderFolio: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly progress: ReceivingProgress;
}

/** A receipt in progress, as the list shows it. */
export interface ReceivingDraftSummary {
  readonly id: string;
  readonly supplierName: string;
  readonly orderFolio: number | null;
  readonly lineCount: number;
  readonly updatedAt: string;
}

/** A sent order of a supplier that has not arrived whole. */
export interface OpenOrderSummary {
  readonly orderId: string;
  readonly folio: number;
  readonly sentAt: string | null;
  readonly lineCount: number;
  readonly partlyReceived: boolean;
}

/** What starting a receipt asks for. */
export interface StartReceivingRequest {
  readonly supplierId: string;
  /** The order to receive, or null to receive without one. */
  readonly orderId: string | null;
}

/** How starting a receipt ended. */
export type StartReceivingResult =
  | { readonly status: 'started'; readonly draft: ReceivingDraft }
  | { readonly status: 'supplier_not_found' }
  | { readonly status: 'order_not_found' }
  /** The order is a draft, or it is of another supplier. */
  | { readonly status: 'order_not_open' };

/** What the panel asks for when a code is scanned or typed. */
export interface LookupReceivingRequest {
  readonly supplierId: string;
  readonly text: string;
}

/** What a scanned or typed code is. */
export type LookupReceivingResult =
  /** One product. A code of a package adds its pieces with each scan. */
  | { readonly status: 'found'; readonly product: ReceivingProduct; readonly unitsPerScanMilli: number }
  /** Several products share the code, or the text was a name: the person picks one. */
  | { readonly status: 'choose'; readonly products: readonly ReceivingProduct[] }
  | { readonly status: 'unknown' };

/** What saving a draft sends: its content, never its supplier, order or progress, which only the main process writes. */
export interface SaveReceivingDraftRequest {
  readonly draftId: string;
  readonly content: ReceivingDraftContent;
}

/** How saving a draft ended. */
export type SaveReceivingDraftResult = { readonly status: 'saved'; readonly updatedAt: string } | { readonly status: 'not_found' };

/** What linking an unknown code to a product asks for: it becomes a code of the supplier for that product. */
export interface LinkReceivingCodeRequest {
  readonly supplierId: string;
  readonly productId: string;
  readonly code: string;
  readonly ownerPin?: string;
}

/** How linking a code ended. */
export type LinkReceivingCodeResult =
  | { readonly status: 'linked'; readonly product: ReceivingProduct }
  | { readonly status: 'supplier_not_found' }
  | { readonly status: 'product_not_found' }
  | OwnerRefusalResult;

/** What finishing a draft asks for. */
export interface FinishReceivingRequest {
  readonly draftId: string;
  readonly ownerPin?: string;
}

/** A receipt that finishing recorded. */
export interface FinishedReceipt {
  readonly folio: number;
  readonly orderFolio: number;
  /** True for the order created while receiving. */
  readonly isCreatedOrder: boolean;
  readonly totalCents: number;
  readonly differences: readonly ReceiptDifference[];
}

/** How finishing a draft ended. */
export type FinishReceivingResult =
  | { readonly status: 'finished'; readonly receipts: readonly FinishedReceipt[] }
  | { readonly status: 'not_found' }
  | { readonly status: 'empty' }
  /** A line that arrived has no cost: the receipt needs one. */
  | { readonly status: 'missing_cost'; readonly productName: string }
  /** The order is no longer open to receive. */
  | { readonly status: 'order_not_open' }
  /** The lots or serials of a line do not match what arrived (ADR 0148). */
  | { readonly status: 'trace_problem'; readonly productName: string; readonly problem: TraceProblem }
  | OwnerRefusalResult;

/** The channels of the fast receiving panel. */
export const RECEIVING_CHANNELS = {
  openOrders: 'receiving:open-orders',
  listDrafts: 'receiving:list-drafts',
  getDraft: 'receiving:get-draft',
  start: 'receiving:start',
  lookup: 'receiving:lookup',
  saveDraft: 'receiving:save-draft',
  discardDraft: 'receiving:discard-draft',
  linkCode: 'receiving:link-code',
  finish: 'receiving:finish',
} as const;

/** What the screen can ask the main process for the fast receiving panel. */
export interface ReceivingApi {
  /** The sent orders of a supplier that have not arrived whole, newest first. */
  openOrders(supplierId: string): Promise<OpenOrderSummary[]>;
  /** The receipts in progress, newest first. */
  listDrafts(): Promise<ReceivingDraftSummary[]>;
  getDraft(draftId: string): Promise<ReceivingDraft | null>;
  start(request: StartReceivingRequest): Promise<StartReceivingResult>;
  lookup(request: LookupReceivingRequest): Promise<LookupReceivingResult>;
  saveDraft(request: SaveReceivingDraftRequest): Promise<SaveReceivingDraftResult>;
  discardDraft(draftId: string): Promise<void>;
  linkCode(request: LinkReceivingCodeRequest): Promise<LinkReceivingCodeResult>;
  finish(request: FinishReceivingRequest): Promise<FinishReceivingResult>;
}

/** A scan split into how many times it counts and the code itself. */
export interface ScanReading {
  /** How many times the code counts, as typed before `*`, such as "12" or "2.5"; "1" when there was none. */
  readonly countText: string;
  readonly code: string;
}

/**
 * Splits what was scanned or typed into its count and its code, the way the sale screen reads `12*code`.
 *
 * @param text what the box holds
 * @returns the count and the code, or null when there is no code or the count is not a number
 */
export function readScan(text: string): ScanReading | null {
  const trimmed = text.trim();
  const star = trimmed.indexOf('*');
  if (star < 0) {
    return trimmed === '' || trimmed.length > MAX_SCAN_LENGTH ? null : { countText: '1', code: trimmed };
  }
  const countText = trimmed.slice(0, star).trim();
  const code = trimmed.slice(star + 1).trim();
  if (!/^[0-9]+(\.[0-9]{1,3})?$/.test(countText) || code === '' || code.length > MAX_SCAN_LENGTH) {
    return null;
  }
  return { countText, code };
}

/**
 * Adds what a scan brought to the lines: to the line of the product if it has one, else as a new line at the end.
 *
 * @param lines the lines of the panel
 * @param product the product that was scanned
 * @param addMilli what to add, in thousandths of the unit; negative to take away, never below zero
 * @param startingCostE6 the cost a new line starts with
 * @returns the new lines and the position of the line that changed
 */
export function addToLines(lines: readonly ReceivingLine[], product: ReceivingProduct, addMilli: number, startingCostE6: number | null): { readonly lines: ReceivingLine[]; readonly index: number } {
  const index = lines.findIndex((line) => line.productId === product.productId);
  if (index < 0) {
    const added: ReceivingLine = { ...product, orderedMilli: 0, alreadyReceivedMilli: 0, quantityMilli: clampQuantity(addMilli), unitCostE6: startingCostE6, orderCostE6: null };
    return { lines: [...lines, added], index: lines.length };
  }
  const changed = lines.map((line, position) => (position === index ? { ...line, quantityMilli: clampQuantity(line.quantityMilli + addMilli), unitCostE6: line.unitCostE6 ?? line.orderCostE6 ?? startingCostE6 } : line));
  return { lines: changed, index };
}

function clampQuantity(milli: number): number {
  return Math.min(MAX_ORDER_QUANTITY_MILLI, Math.max(0, milli));
}

/**
 * Fills every line of the order with what is still missing at the cost of the order («Recibir todo lo pedido»). A line that
 * already has a quantity or a cost keeps the cost that was typed.
 *
 * @param lines the lines of the panel
 * @returns the lines with what is pending of each one
 */
export function receiveEverythingOrdered(lines: readonly ReceivingLine[]): ReceivingLine[] {
  return lines.map((line) => {
    const pendingMilli = Math.max(0, line.orderedMilli - line.alreadyReceivedMilli);
    if (line.orderedMilli === 0 || pendingMilli === 0) {
      return line;
    }
    return { ...line, quantityMilli: pendingMilli, unitCostE6: line.unitCostE6 ?? line.orderCostE6 };
  });
}

/**
 * The VAT of an amount before VAT, rounded half up to the cent.
 *
 * @param cents the amount before VAT
 * @param taxRate the VAT of the product
 * @returns the VAT in cents
 */
export function vatCentsOf(cents: number, taxRate: TaxRate): number {
  if (taxRate.factor === 'exempt' || taxRate.rateBp === 0) {
    return 0;
  }
  return Number((BigInt(cents) * BigInt(taxRate.rateBp) * 2n + 10_000n) / 20_000n);
}

/** What the lines add up to. */
export interface ReceivingTotals {
  readonly subtotalCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  /** How many lines arrived without a cost. */
  readonly linesWithoutCost: number;
}

/**
 * Adds up what is arriving, before VAT and with VAT, line by line as an invoice does.
 *
 * @param lines the lines of the panel
 * @returns the subtotal, the VAT, the total and the lines that still need a cost
 */
export function receivingTotals(lines: readonly ReceivingLine[]): ReceivingTotals {
  let subtotalCents = 0;
  let vatCents = 0;
  let linesWithoutCost = 0;
  for (const line of lines) {
    if (line.quantityMilli === 0) {
      continue;
    }
    if (line.unitCostE6 === null) {
      linesWithoutCost += 1;
      continue;
    }
    const cents = orderLineCents(line.unitCostE6, line.quantityMilli);
    subtotalCents += cents;
    vatCents += vatCentsOf(cents, line.taxRate);
  }
  return { subtotalCents, vatCents, totalCents: subtotalCents + vatCents, linesWithoutCost };
}

/**
 * The cost with VAT of a line, for the box «Costo c/IVA».
 *
 * @param line the line
 * @returns millionths of a peso, or null without a cost
 */
export function lineCostWithVatE6(line: Pick<ReceivingLine, 'unitCostE6' | 'taxRate'>): number | null {
  return line.unitCostE6 === null ? null : costWithTaxE6(line.unitCostE6, line.taxRate);
}

/**
 * The cost a line starts with (E1-81). The cost of the product in F10 comes first: it is always kept without VAT (ADR 0110),
 * while the cost of an order line was typed by hand in a box that did not say which one it was. Then the list of the
 * supplier, and last the cost of the order.
 *
 * @param product the product of the line
 * @param orderCostE6 the cost of the order line, already without VAT, or null
 * @returns millionths of a peso without VAT, or null when nothing is known
 */
export function startingCostE6(product: Pick<ReceivingProduct, 'previousCostE6' | 'listCostE6'>, orderCostE6: number | null = null): number | null {
  return product.previousCostE6 ?? product.listCostE6 ?? orderCostE6;
}

/** One cent, in millionths of a peso. */
const CENT_E6 = 10_000;

/**
 * Reads the cost of an order line without VAT (E1-81). The box of the order never said whether its cost had VAT, and an
 * owner who reads every cost with VAT typed it so. When the order cost is exactly the cost of the product with its VAT, as
 * F10 shows it (to the millionth or to the cent), it is that cost with VAT, and the cost of the product is returned.
 *
 * @param orderCostE6 the cost of the order line, or null
 * @param productCostE6 the cost of the product without VAT, or null
 * @param taxRate the VAT of the product
 * @returns the cost of the order without VAT, in millionths of a peso, or null
 */
export function orderCostWithoutVatE6(orderCostE6: number | null, productCostE6: number | null, taxRate: TaxRate): number | null {
  if (orderCostE6 === null || productCostE6 === null || taxRate.factor === 'exempt' || taxRate.rateBp === 0) {
    return orderCostE6;
  }
  const withVatE6 = costWithTaxE6(productCostE6, taxRate);
  const withVatToTheCentE6 = Math.round(withVatE6 / CENT_E6) * CENT_E6;
  return orderCostE6 === withVatE6 || orderCostE6 === withVatToTheCentE6 ? productCostE6 : orderCostE6;
}

/** The VAT the invoice boxes use when no line with a cost says otherwise: 16 %, the general rate. */
const GENERAL_VAT_BP = 1_600;

/**
 * Works out the other amount of the invoice from the one typed (E1-81): the total with VAT from the subtotal, or the
 * subtotal from the total. Lines can have different VAT rates, so the ratio is the one of the lines received with a cost;
 * with none, the general 16 %. Integers only, rounded half up to the cent.
 *
 * @param typedCents the amount typed, in cents
 * @param typed which amount it is
 * @param lines the lines of the panel
 * @returns the other amount, in cents
 */
export function otherInvoiceAmountCents(typedCents: number, typed: 'subtotal' | 'total', lines: readonly ReceivingLine[]): number {
  const totals = receivingTotals(lines);
  const [subtotal, total] = totals.subtotalCents > 0 ? [BigInt(totals.subtotalCents), BigInt(totals.totalCents)] : [10_000n, BigInt(10_000 + GENERAL_VAT_BP)];
  const [from, to] = typed === 'subtotal' ? [subtotal, total] : [total, subtotal];
  return Number((BigInt(typedCents) * to * 2n + from) / (from * 2n));
}

/** An empty progress: nothing of the draft was recorded yet. */
export const NO_PROGRESS: ReceivingProgress = { createdOrderId: null, mainReceiptId: null, extraReceiptId: null };
