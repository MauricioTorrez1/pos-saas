import {
  STOCK_TRACKINGS,
  TRACEABILITY_CHANNELS,
  type ExpiryAlert,
  type LotBalance,
  type ProductControls,
  type RegisterControlledStockRequest,
  type RegisterControlledStockResult,
  type SerialCheck,
  type SerialTrace,
  type SetProductControlsRequest,
  type SetProductControlsResult,
  type StockTracking,
  type WriteOffLotRequest,
  type WriteOffLotResult,
  MAX_SERIAL_LENGTH,
} from '../../shared/traceability';
import { PRESCRIPTION_RULES, type PrescriptionRule } from '../../shared/prescription';
import type { AnswerSignedIn } from '../catalog-export/catalog-export-ipc';
import { parseProductId } from '../inventory/inventory-request';
import { parseOwnerPin } from '../products/product-request';
import { parseLotEntries, parseSerials, parseUuid } from '../purchasing/purchasing-request';
import { assertTraceCount, type TraceabilityBook } from './traceability-book';

function record(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function serialText(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_SERIAL_LENGTH) {
    throw new TypeError('Expected a serial number');
  }
  return value;
}

function withPin<T extends object>(request: T, pin: string | undefined): T & { ownerPin?: string } {
  return pin === undefined ? request : { ...request, ownerPin: pin };
}

/**
 * Checks what the panel of a product sends to set its controls (ADR 0148).
 *
 * @param value whatever crossed the bridge
 * @returns the request
 * @throws TypeError if a field is missing or has the wrong type
 */
export function parseSetControlsRequest(value: unknown): SetProductControlsRequest {
  const request = record(value, 'the controls of a product');
  if (typeof request.tracking !== 'string' || !(STOCK_TRACKINGS as readonly string[]).includes(request.tracking)) {
    throw new TypeError('Expected none, lot or serial');
  }
  if (typeof request.ageRestricted !== 'boolean') {
    throw new TypeError('Expected whether the product asks for the age of the buyer');
  }
  if (request.prescription !== undefined && (typeof request.prescription !== 'string' || !(PRESCRIPTION_RULES as readonly string[]).includes(request.prescription))) {
    throw new TypeError('Expected none, required or retained');
  }
  return withPin(
    {
      productId: parseProductId(request.productId),
      tracking: request.tracking as StockTracking,
      ageRestricted: request.ageRestricted,
      ...(request.prescription === undefined ? {} : { prescription: request.prescription as PrescriptionRule }),
    },
    parseOwnerPin(request.ownerPin),
  );
}

/**
 * Checks the stock that the owner puts into lots or serials.
 *
 * @param value whatever crossed the bridge
 * @returns the request
 * @throws TypeError if a field is missing or has the wrong type
 */
export function parseRegisterStockRequest(value: unknown): RegisterControlledStockRequest {
  const request = record(value, 'stock to register in lots or serials');
  const lots = request.lots === undefined ? undefined : parseLotEntries(request.lots);
  const serials = request.serials === undefined ? undefined : parseSerials(request.serials);
  assertTraceCount((lots?.length ?? 0) + (serials?.length ?? 0));
  return withPin(
    { productId: parseProductId(request.productId), ...(lots === undefined ? {} : { lots }), ...(serials === undefined ? {} : { serials }) },
    parseOwnerPin(request.ownerPin),
  );
}

/**
 * Checks a write-off of a lot.
 *
 * @param value whatever crossed the bridge
 * @returns the request
 * @throws TypeError if a field is missing or has the wrong type
 */
export function parseWriteOffLotRequest(value: unknown): WriteOffLotRequest {
  const request = record(value, 'a write-off of a lot');
  if (typeof request.quantityMilli !== 'number' || !Number.isSafeInteger(request.quantityMilli)) {
    throw new TypeError('Expected the quantity in thousandths');
  }
  if (typeof request.reason !== 'string' || request.reason.length > 200) {
    throw new TypeError('Expected a reason of at most 200 characters');
  }
  return withPin({ lotId: parseUuid(request.lotId, 'a lot'), quantityMilli: request.quantityMilli, reason: request.reason }, parseOwnerPin(request.ownerPin));
}

/**
 * Answers the screen about the controlled products: their flags, their lots and serials, the alerts of expiry and the
 * history of a serial (F4-16, F4-17, F4-20, ADR 0148).
 *
 * @param answerSignedIn registers a channel that only answers a person signed in
 * @param book the controlled products of the business
 */
export function registerTraceabilityHandlers(answerSignedIn: AnswerSignedIn, book: TraceabilityBook): void {
  answerSignedIn(TRACEABILITY_CHANNELS.controlsOf, (productId): ProductControls | null => book.controlsOf(parseProductId(productId)));
  answerSignedIn(TRACEABILITY_CHANNELS.setControls, (request): SetProductControlsResult => book.setControls(parseSetControlsRequest(request)));
  answerSignedIn(TRACEABILITY_CHANNELS.registerStock, (request): RegisterControlledStockResult => book.registerStock(parseRegisterStockRequest(request)));
  answerSignedIn(TRACEABILITY_CHANNELS.lotsOf, (productId): readonly LotBalance[] => book.lotsOf(parseProductId(productId)));
  answerSignedIn(TRACEABILITY_CHANNELS.checkSerial, (request): SerialCheck => {
    const body = record(request, 'a serial to check');
    return book.checkSerial(parseProductId(body.productId), serialText(body.serialNumber));
  });
  answerSignedIn(TRACEABILITY_CHANNELS.expiryAlerts, (): readonly ExpiryAlert[] => book.expiryAlerts());
  answerSignedIn(TRACEABILITY_CHANNELS.writeOffLot, (request): WriteOffLotResult => book.writeOffLot(parseWriteOffLotRequest(request)));
  answerSignedIn(TRACEABILITY_CHANNELS.traceSerial, (serialNumber): SerialTrace | null => book.traceSerial(serialText(serialNumber)));
}
