import { MAX_RATE_BP, UNITS, type TaxRate, type Unit } from '@pos-saas/money';

import {
  MAX_SCAN_LENGTH,
  type FinishReceivingRequest,
  type LinkReceivingCodeRequest,
  type LookupReceivingRequest,
  type ReceivingDraftContent,
  type ReceivingLine,
  type SaveReceivingDraftRequest,
  type StartReceivingRequest,
} from '../../shared/fast-receiving';
import { MAX_DOCUMENT_FOLIO_LENGTH } from '../../shared/purchase-receipt';
import { MAX_ORDER_LINES, MAX_ORDER_QUANTITY_MILLI, MAX_ORDER_UNIT_COST_E6 } from '../../shared/supplier-order';
import { parseProductId } from '../inventory/inventory-request';
import { parseOwnerPin } from '../products/product-request';
import { parseLotEntries, parseSerials, parseUuid } from './purchasing-request';

/** A name or a code longer than this is not one: the draft is refused before it reaches the database. */
const MAX_NAME_LENGTH = 300;

function asRecord(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, description: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`Expected ${description} as text of at most ${maxLength} characters`);
  }
  return value;
}

function nullableText(value: unknown, description: string, maxLength: number): string | null {
  return value === null ? null : text(value, description, maxLength);
}

function wholeNumber(value: unknown, description: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new TypeError(`Expected ${description} as a whole number from 0 to ${max}`);
  }
  return value;
}

function nullableWholeNumber(value: unknown, description: string, max: number): number | null {
  return value === null ? null : wholeNumber(value, description, max);
}

function unitOf(value: unknown): Unit {
  if (typeof value !== 'string' || !(UNITS as readonly string[]).includes(value)) {
    throw new TypeError('Expected a unit of measure');
  }
  return value as Unit;
}

function taxRateOf(value: unknown): TaxRate {
  const rate = asRecord(value, 'a tax rate');
  if (rate.factor !== 'rate' && rate.factor !== 'exempt') {
    throw new TypeError('Expected the factor of a tax rate');
  }
  return { factor: rate.factor, rateBp: wholeNumber(rate.rateBp, 'the tax rate', MAX_RATE_BP) };
}

function pinOf(value: unknown): { readonly ownerPin?: string } {
  const ownerPin = parseOwnerPin(value);
  return ownerPin === undefined ? {} : { ownerPin };
}

function lineOf(value: unknown): ReceivingLine {
  const line = asRecord(value, 'a line of the receipt');
  return {
    productId: parseProductId(line.productId),
    name: text(line.name, 'the name of the product', MAX_NAME_LENGTH),
    unit: unitOf(line.unit),
    taxRate: taxRateOf(line.taxRate),
    barcode: nullableText(line.barcode, 'a barcode', MAX_SCAN_LENGTH),
    supplierCode: nullableText(line.supplierCode, 'a code of the supplier', MAX_NAME_LENGTH),
    listCostE6: nullableWholeNumber(line.listCostE6, 'a list cost', MAX_ORDER_UNIT_COST_E6),
    previousCostE6: nullableWholeNumber(line.previousCostE6, 'a previous cost', MAX_ORDER_UNIT_COST_E6),
    // Only shown: the draft is read with the stock and the price of now (E1-81), so a draft saved before keeps working.
    stockMilli: Number.isSafeInteger(line.stockMilli) ? (line.stockMilli as number) : 0,
    unitPriceE4: Number.isSafeInteger(line.unitPriceE4) && (line.unitPriceE4 as number) >= 0 ? (line.unitPriceE4 as number) : 0,
    orderedMilli: wholeNumber(line.orderedMilli, 'what was ordered', MAX_ORDER_QUANTITY_MILLI),
    alreadyReceivedMilli: wholeNumber(line.alreadyReceivedMilli, 'what arrived before', Number.MAX_SAFE_INTEGER),
    quantityMilli: wholeNumber(line.quantityMilli, 'what arrives', MAX_ORDER_QUANTITY_MILLI),
    unitCostE6: nullableWholeNumber(line.unitCostE6, 'a cost', MAX_ORDER_UNIT_COST_E6),
    orderCostE6: nullableWholeNumber(line.orderCostE6, 'the cost of the order', MAX_ORDER_UNIT_COST_E6),
    // A controlled product keeps the lots or serials typed so far (F4-16, F4-17, ADR 0147); finishing checks them again.
    ...(line.tracking === 'lot' || line.tracking === 'serial' ? { tracking: line.tracking } : {}),
    ...(line.lots === undefined ? {} : { lots: parseLotEntries(line.lots) }),
    ...(line.serials === undefined ? {} : { serials: parseSerials(line.serials) }),
  };
}

/**
 * Checks the content of a draft that came over the bridge. Finishing it checks the rules of the receipt again.
 *
 * @param value what the screen sent
 * @returns the content, with only the fields it knows
 * @throws TypeError if something is missing, has the wrong type, or a product is twice
 */
export function parseReceivingDraftContent(value: unknown): ReceivingDraftContent {
  const content = asRecord(value, 'the content of a receipt in progress');
  if (!Array.isArray(content.lines) || content.lines.length > MAX_ORDER_LINES) {
    throw new TypeError(`Expected at most ${MAX_ORDER_LINES} lines`);
  }
  const lines = content.lines.map(lineOf);
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
    throw new TypeError('Expected each product once');
  }
  return {
    lines,
    documentFolio: text(content.documentFolio, 'the folio of the invoice', MAX_DOCUMENT_FOLIO_LENGTH),
    documentSubtotalCents: nullableWholeNumber(content.documentSubtotalCents, 'the subtotal of the invoice', Number.MAX_SAFE_INTEGER),
    invoiceTotalCents: nullableWholeNumber(content.invoiceTotalCents, 'the total of the invoice', Number.MAX_SAFE_INTEGER),
  };
}

/**
 * Checks a request to save a draft.
 *
 * @param value what the screen sent
 * @returns the draft and its content
 * @throws TypeError if the shape is wrong
 */
export function parseSaveReceivingDraftRequest(value: unknown): SaveReceivingDraftRequest {
  const request = asRecord(value, 'a receipt in progress to save');
  return { draftId: parseUuid(request.draftId, 'a receipt in progress'), content: parseReceivingDraftContent(request.content) };
}

/**
 * Checks a request to start a receipt.
 *
 * @param value what the screen sent
 * @returns the supplier and the order, or null for none
 * @throws TypeError if the shape is wrong
 */
export function parseStartReceivingRequest(value: unknown): StartReceivingRequest {
  const request = asRecord(value, 'a receipt to start');
  return { supplierId: parseUuid(request.supplierId, 'a supplier'), orderId: request.orderId === null ? null : parseUuid(request.orderId, 'an order') };
}

/**
 * Checks a scanned or typed code.
 *
 * @param value what the screen sent
 * @returns the supplier and the text
 * @throws TypeError if the shape is wrong
 */
export function parseLookupReceivingRequest(value: unknown): LookupReceivingRequest {
  const request = asRecord(value, 'a code to look up');
  return { supplierId: parseUuid(request.supplierId, 'a supplier'), text: text(request.text, 'the code', MAX_SCAN_LENGTH) };
}

/**
 * Checks a request to link a code to a product.
 *
 * @param value what the screen sent
 * @returns the supplier, the product, the code and the PIN when there is one
 * @throws TypeError if the shape is wrong or the code is empty
 */
export function parseLinkReceivingCodeRequest(value: unknown): LinkReceivingCodeRequest {
  const request = asRecord(value, 'a code to link');
  const code = text(request.code, 'the code', MAX_SCAN_LENGTH);
  if (code.trim() === '') {
    throw new TypeError('Expected a code that is not empty');
  }
  return {
    supplierId: parseUuid(request.supplierId, 'a supplier'),
    productId: parseProductId(request.productId),
    code,
    ...pinOf(request.ownerPin),
  };
}

/**
 * Checks a request to finish a draft.
 *
 * @param value what the screen sent
 * @returns the draft and the PIN when there is one
 * @throws TypeError if the shape is wrong
 */
export function parseFinishReceivingRequest(value: unknown): FinishReceivingRequest {
  const request = asRecord(value, 'a receipt to finish');
  return {
    draftId: parseUuid(request.draftId, 'a receipt in progress'),
    ...pinOf(request.ownerPin),
  };
}
