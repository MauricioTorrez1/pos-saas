import {
  MAX_ORDER_LINES,
  type ChangeSupplierLinkRequest,
  type CreateSuggestedOrdersRequest,
  MAX_CODES_PER_SUPPLIER_PRODUCT,
  type ExportOrderRequest,
  type OrderActionRequest,
  type OrderMoreRequest,
  type OrderLineRequest,
  type SaveOrderRequest,
  type SaveSupplierRequest,
  type SearchOrderProductsRequest,
  type SetReorderLevelRequest,
  type SetSupplierCodesRequest,
  type SupplierCode,
  type SupplierProductRef,
  type UnlinkSupplierRequest,
} from '../../shared/supplier-order';
import type { ReceiptLineRequest, RecordReceiptRequest } from '../../shared/purchase-receipt';
import type { ChooseProductsRequest, CloseCountRequest, SaveCountRequest, SetReorderLevelsRequest } from '../../shared/cycle-count';
import type { PaySupplierRequest } from '../../shared/supplier-payable';
import type { AnswerReviewRequest, SaveReviewScheduleRequest } from '../../shared/order-review';
import { MAX_LOT_CODE_LENGTH, MAX_SERIAL_LENGTH, MAX_TRACE_ENTRIES, type LotEntry } from '../../shared/traceability';
import { parseProductId } from '../inventory/inventory-request';
import { parseOwnerPin } from '../products/product-request';

/** The most suppliers one request of suggested orders names. */
const MAX_SUGGESTED_SUPPLIERS = 200;

/** A text longer than this is not a name, a code or a note, so it is refused before anything looks at it. */
const MAX_TEXT_LENGTH = 1000;

function asRecord(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, description: string): string {
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
    throw new TypeError(`Expected ${description} as text of at most ${MAX_TEXT_LENGTH} characters`);
  }
  return value;
}

function nullableText(value: unknown, description: string): string | null {
  return value === null ? null : requireText(value, description);
}

function requireInteger(value: unknown, description: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Expected ${description} as a whole number of zero or more`);
  }
  return value;
}

function nullableInteger(value: unknown, description: string): number | null {
  return value === null ? null : requireInteger(value, description);
}

const UUID_V7_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Checks the id of a supplier or of an order that came over the bridge.
 *
 * @param value what the screen sent
 * @param description what the id is, for the error
 * @returns the id
 * @throws TypeError if it is not a UUIDv7
 */
export function parseUuid(value: unknown, description: string): string {
  if (typeof value !== 'string' || !UUID_V7_TEXT.test(value)) {
    throw new TypeError(`Expected the UUIDv7 of ${description}`);
  }
  return value;
}

/**
 * Checks a supplier that came over the bridge. The service checks the rules of the business; this checks the shape.
 *
 * @param value what the screen sent
 * @returns the request, with only the fields it knows
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSaveSupplierRequest(value: unknown): SaveSupplierRequest {
  const request = asRecord(value, 'a supplier');
  if (typeof request.isActive !== 'boolean') {
    throw new TypeError('Expected whether the supplier is active');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    ...(request.supplierId === undefined ? {} : { supplierId: parseUuid(request.supplierId, 'a supplier') }),
    ...(request.expectedRevision === undefined ? {} : { expectedRevision: requireInteger(request.expectedRevision, 'the revision') }),
    name: requireText(request.name, 'the name'),
    contact: nullableText(request.contact, 'the contact'),
    notes: nullableText(request.notes, 'the notes'),
    isActive: request.isActive,
    ...(request.paymentTermsDays === undefined ? {} : { paymentTermsDays: requireInteger(request.paymentTermsDays, 'the days of credit') }),
    ...(request.leadTimeDays === undefined ? {} : { leadTimeDays: nullableInteger(request.leadTimeDays, 'the days of delivery') }),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

function parseCodes(value: unknown): SupplierCode[] {
  if (!Array.isArray(value) || value.length > MAX_CODES_PER_SUPPLIER_PRODUCT) {
    throw new TypeError('Expected a list of codes of the supplier');
  }
  return value.map((entry) => {
    const code = asRecord(entry, 'a code of the supplier');
    return {
      supplierCode: requireText(code.supplierCode, 'the code of the supplier'),
      listCostE6: nullableInteger(code.listCostE6, 'the list cost'),
      purchaseUnit: nullableText(code.purchaseUnit, 'the presentation'),
    };
  });
}

/**
 * Checks the codes of a supplier for a product that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSetSupplierCodesRequest(value: unknown): SetSupplierCodesRequest {
  const request = asRecord(value, 'the codes of a supplier');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    supplierId: parseUuid(request.supplierId, 'a supplier'),
    productId: parseProductId(request.productId),
    codes: parseCodes(request.codes),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a change of one supplier of a product that came over the bridge (E1-58).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseChangeSupplierLinkRequest(value: unknown): ChangeSupplierLinkRequest {
  const request = asRecord(value, 'a change of a supplier of a product');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    productId: parseProductId(request.productId),
    fromSupplierId: parseUuid(request.fromSupplierId, 'the supplier the product has'),
    toSupplierId: parseUuid(request.toSupplierId, 'the supplier the product will have'),
    codes: parseCodes(request.codes),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a supplier and a product that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the supplier and the product
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSupplierProductRef(value: unknown): SupplierProductRef {
  const ref = asRecord(value, 'a supplier and a product');
  return { supplierId: parseUuid(ref.supplierId, 'a supplier'), productId: parseProductId(ref.productId) };
}

/**
 * Checks the removal of a supplier from a product that came over the bridge (E1-58).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseUnlinkSupplierRequest(value: unknown): UnlinkSupplierRequest {
  const request = asRecord(value, 'the removal of a supplier');
  if (typeof request.removeFromDrafts !== 'boolean') {
    throw new TypeError('Expected whether to take the product off the drafts');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    ...parseSupplierProductRef(request),
    removeFromDrafts: request.removeFromDrafts,
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a search for products to order that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSearchOrderProductsRequest(value: unknown): SearchOrderProductsRequest {
  const request = asRecord(value, 'a search');
  return {
    supplierId: request.supplierId === null ? null : parseUuid(request.supplierId, 'a supplier'),
    text: requireText(request.text, 'the text'),
  };
}

/**
 * Checks a reorder level that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSetReorderLevelRequest(value: unknown): SetReorderLevelRequest {
  const request = asRecord(value, 'a reorder level');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    productId: parseProductId(request.productId),
    minimumMilli: requireInteger(request.minimumMilli, 'the minimum'),
    ...(request.reorderPointMilli === undefined ? {} : { reorderPointMilli: nullableInteger(request.reorderPointMilli, 'the reorder point') }),
    maximumMilli: nullableInteger(request.maximumMilli, 'the maximum'),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks the suppliers whose suggested orders the person asks to create.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if the list is missing, too long or has something that is not a UUIDv7
 */
export function parseCreateSuggestedOrdersRequest(value: unknown): CreateSuggestedOrdersRequest {
  const request = asRecord(value, 'the suppliers to order from');
  if (!Array.isArray(request.supplierIds) || request.supplierIds.length > MAX_SUGGESTED_SUPPLIERS) {
    throw new TypeError(`Expected a list of at most ${MAX_SUGGESTED_SUPPLIERS} suppliers`);
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    supplierIds: request.supplierIds.map((supplierId) => parseUuid(supplierId, 'a supplier')),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

function parseLine(value: unknown): OrderLineRequest {
  const line = asRecord(value, 'a line of the order');
  return {
    productId: parseProductId(line.productId),
    supplierCode: nullableText(line.supplierCode, 'the code of the supplier'),
    quantityMilli: requireInteger(line.quantityMilli, 'the quantity'),
    unitCostE6: nullableInteger(line.unitCostE6, 'the cost'),
  };
}

/**
 * Checks an order that came over the bridge. The service checks the rules of the business, such as the units and the limits;
 * this checks the shape.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseSaveOrderRequest(value: unknown): SaveOrderRequest {
  const request = asRecord(value, 'an order');
  if (!Array.isArray(request.lines) || request.lines.length > MAX_ORDER_LINES) {
    throw new TypeError(`Expected a list of at most ${MAX_ORDER_LINES} lines`);
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    ...(request.orderId === undefined ? {} : { orderId: parseUuid(request.orderId, 'an order') }),
    ...(request.expectedRevision === undefined ? {} : { expectedRevision: requireInteger(request.expectedRevision, 'the revision') }),
    supplierId: parseUuid(request.supplierId, 'a supplier'),
    notes: nullableText(request.notes, 'the notes'),
    lines: request.lines.map(parseLine),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks the request to send or discard an order that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseOrderActionRequest(value: unknown): OrderActionRequest {
  const request = asRecord(value, 'an order action');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    orderId: parseUuid(request.orderId, 'an order'),
    expectedRevision: requireInteger(request.expectedRevision, 'the revision'),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks the request to add a product to the draft order of a supplier that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if it is not shaped as one
 */
export function parseOrderMoreRequest(value: unknown): OrderMoreRequest {
  const request = asRecord(value, 'a request to order more');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    productId: parseProductId(request.productId),
    supplierId: parseUuid(request.supplierId, 'a supplier'),
    ...(request.quantityMilli === undefined ? {} : { quantityMilli: requireInteger(request.quantityMilli, 'the quantity') }),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks the request to export an order that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseExportOrderRequest(value: unknown): ExportOrderRequest {
  const request = asRecord(value, 'an export');
  if (request.format !== 'xlsx' && request.format !== 'pdf') {
    throw new TypeError('Expected the format to be xlsx or pdf');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    orderId: parseUuid(request.orderId, 'an order'),
    format: request.format,
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a path that came over the bridge.
 *
 * @param value what the screen sent
 * @returns the path
 * @throws TypeError if it is not a text
 */
export function parsePath(value: unknown): string {
  return requireText(value, 'a path');
}

function parseReceiptLine(value: unknown): ReceiptLineRequest {
  const line = asRecord(value, 'a line of the receipt');
  return {
    lineNumber: requireInteger(line.lineNumber, 'the line of the order'),
    quantityMilli: requireInteger(line.quantityMilli, 'the quantity'),
    unitCostE6: requireInteger(line.unitCostE6, 'the cost'),
    ...(line.lots === undefined ? {} : { lots: parseLotEntries(line.lots) }),
    ...(line.serials === undefined ? {} : { serials: parseSerials(line.serials) }),
  };
}

/**
 * Checks the lots of a line that came over the bridge (F4-16). The book checks the codes, the dates and the sum.
 *
 * @param value what the screen sent
 * @returns the lots
 * @throws TypeError if a lot is missing a field or has the wrong type
 */
export function parseLotEntries(value: unknown): LotEntry[] {
  if (!Array.isArray(value) || value.length > MAX_TRACE_ENTRIES) {
    throw new TypeError(`Expected at most ${MAX_TRACE_ENTRIES} lots`);
  }
  return value.map((item) => {
    const lot = asRecord(item, 'a lot');
    if (typeof lot.code !== 'string' || lot.code.length > MAX_LOT_CODE_LENGTH) {
      throw new TypeError('Expected the code of a lot');
    }
    if (lot.expiresOn !== null && typeof lot.expiresOn !== 'string') {
      throw new TypeError('Expected the expiry of a lot as a day or null');
    }
    return { code: lot.code, expiresOn: lot.expiresOn, quantityMilli: requireInteger(lot.quantityMilli, 'the quantity of a lot') };
  });
}

/**
 * Checks the serials of a line that came over the bridge (F4-17).
 *
 * @param value what the screen sent
 * @returns the serials as they were typed
 * @throws TypeError if one is not a short text
 */
export function parseSerials(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TRACE_ENTRIES) {
    throw new TypeError(`Expected at most ${MAX_TRACE_ENTRIES} serials`);
  }
  return value.map((serial) => {
    if (typeof serial !== 'string' || serial.length > MAX_SERIAL_LENGTH) {
      throw new TypeError('Expected a serial number');
    }
    return serial;
  });
}

/**
 * Checks a receipt that came over the bridge (F2-13). The service checks the rules of the business, such as the lines of the
 * order and the units; this checks the shape.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseRecordReceiptRequest(value: unknown): RecordReceiptRequest {
  const request = asRecord(value, 'a receipt');
  if (!Array.isArray(request.lines) || request.lines.length > MAX_ORDER_LINES) {
    throw new TypeError(`Expected a list of at most ${MAX_ORDER_LINES} lines`);
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    orderId: parseUuid(request.orderId, 'an order'),
    documentFolio: nullableText(request.documentFolio, 'the folio of the document'),
    documentSubtotalCents: nullableInteger(request.documentSubtotalCents, 'the subtotal of the document'),
    lines: request.lines.map(parseReceiptLine),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a payment to a supplier that came over the bridge (F2-14). The service checks the amount against the balance.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if something is missing or has the wrong type
 */
export function parsePaySupplierRequest(value: unknown): PaySupplierRequest {
  const request = asRecord(value, 'a payment');
  if (request.method !== 'cash' && request.method !== 'transfer') {
    throw new TypeError('Expected the payment to be cash or transfer');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    receiptId: parseUuid(request.receiptId, 'a receipt'),
    amountCents: requireInteger(request.amountCents, 'the amount'),
    method: request.method,
    reference: nullableText(request.reference, 'the reference'),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks how the owner asks to choose the products of a count or of the sheet of levels (F2-16).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if it is not one
 */
export function parseChooseProductsRequest(value: unknown): ChooseProductsRequest {
  const request = asRecord(value, 'a choice of products');
  if (request.selection !== 'search' && request.selection !== 'abc' && request.selection !== 'random' && request.selection !== 'low_stock') {
    throw new TypeError('Expected a selection of search, abc, random or low_stock');
  }
  return { selection: request.selection, text: nullableText(request.text, 'the text'), size: requireInteger(request.size, 'the size') };
}

/**
 * Checks what was counted (F2-16).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if it is not one
 */
export function parseSaveCountRequest(value: unknown): SaveCountRequest {
  const request = asRecord(value, 'a count');
  if (!Array.isArray(request.lines)) {
    throw new TypeError('Expected the lines of the count');
  }
  return {
    countId: parseUuid(request.countId, 'a count'),
    lines: request.lines.map((line: unknown) => {
      const typed = asRecord(line, 'a counted line');
      return { lineNumber: requireInteger(typed.lineNumber, 'the line'), countedMilli: nullableInteger(typed.countedMilli, 'the counted quantity') };
    }),
  };
}

/**
 * Checks the approval or the discard of a count (F2-16).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if it is not one
 */
export function parseCloseCountRequest(value: unknown): CloseCountRequest {
  const request = asRecord(value, 'a count');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return { countId: parseUuid(request.countId, 'a count'), ...(ownerPin === undefined ? {} : { ownerPin }) };
}

/**
 * Checks the levels of several products (F2-16).
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if it is not one
 */
export function parseSetReorderLevelsRequest(value: unknown): SetReorderLevelsRequest {
  const request = asRecord(value, 'some levels');
  if (!Array.isArray(request.levels)) {
    throw new TypeError('Expected the levels of the products');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    levels: request.levels.map((entry: unknown) => {
      const levels = asRecord(entry, 'the levels of a product');
      return {
        productId: parseProductId(levels.productId),
        minimumMilli: requireInteger(levels.minimumMilli, 'the minimum'),
        reorderPointMilli: nullableInteger(levels.reorderPointMilli, 'the reorder point'),
        maximumMilli: nullableInteger(levels.maximumMilli, 'the maximum'),
      };
    }),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks an answer of the order-day review that came over the bridge (E1-70).
 *
 * @param value what the screen sent
 * @returns the answer
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseAnswerReviewRequest(value: unknown): AnswerReviewRequest {
  const request = asRecord(value, 'an answer of the order-day review');
  const decision = request.decision;
  if (decision !== 'order' && decision !== 'skip') {
    throw new TypeError('Expected the answer to be order or skip');
  }
  const ownerPin = parseOwnerPin(request.ownerPin);
  return {
    day: parseReviewDay(request.day),
    productId: parseProductId(request.productId),
    decision,
    supplierId: request.supplierId === null || request.supplierId === undefined ? null : parseUuid(request.supplierId, 'a supplier'),
    quantityMilli: nullableInteger(request.quantityMilli ?? null, 'the quantity'),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

/**
 * Checks a day of the order-day review.
 *
 * @param value what the screen sent
 * @returns the day as `YYYY-MM-DD`
 * @throws TypeError if it is not a day
 */
export function parseReviewDay(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError('Expected a day as YYYY-MM-DD');
  }
  return value;
}

/**
 * Checks a new schedule of the order-day review. Its parts are checked by the service, which knows the suppliers.
 *
 * @param value what the screen sent
 * @returns the request
 * @throws TypeError if the request is not an object
 */
export function parseSaveReviewScheduleRequest(value: unknown): SaveReviewScheduleRequest {
  const request = asRecord(value, 'a schedule of the order-day review');
  const ownerPin = parseOwnerPin(request.ownerPin);
  return { schedule: request.schedule as SaveReviewScheduleRequest['schedule'], ...(ownerPin === undefined ? {} : { ownerPin }) };
}
