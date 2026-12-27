import {
  DINING_CHANNELS,
  MAX_COVERS,
  MAX_LINE_NOTE_LENGTH,
  MAX_VOID_REASON_LENGTH,
  type AddTableLineRequest,
  type MergeTablesRequest,
  type MoveTableRequest,
  type OpenTableRequest,
  type PrepareTableChargeRequest,
  type SetStationPrinterRequest,
  type SplitTableLineRequest,
  type TableLineRequest,
  type VoidTableLineRequest,
} from '../../shared/dining';
import type { AnswerSignedIn } from '../catalog-export/catalog-export-ipc';
import { MAX_MODIFIER_OPTIONS, MAX_SALE_LINES } from '../checkout/pending-sale-request';
import type { DiningBook } from './dining-book';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_QUANTITY_MILLI = 1_000_000;
/** A printer shared by Windows, such as `\\localhost\COCINA`. */
const SHARE_PATH = /^\\\\[^\\/:*?"<>|]+\\[^\\/:*?"<>|]+$/;

function record(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function uuid(value: unknown, description: string): string {
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw new TypeError(`Expected the UUIDv7 of ${description}`);
  }
  return value;
}

function integer(value: unknown, min: number, max: number, description: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`Expected ${description} from ${min} to ${max}`);
  }
  return value;
}

/** Blank means none; spaces at the ends do not count. */
function optionalText(value: unknown, maxLength: number, description: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || value.length > maxLength * 2) {
    throw new TypeError(`Expected ${description} of at most ${maxLength} characters`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new TypeError(`Expected ${description} of at most ${maxLength} characters`);
  }
  return text === '' ? null : text;
}

function uuids(value: unknown, max: number, description: string): string[] {
  if (!Array.isArray(value) || value.length > max) {
    throw new TypeError(`Expected at most ${max} ${description}`);
  }
  const parsed = value.map((entry) => uuid(entry, description));
  if (new Set(parsed).size !== parsed.length) {
    throw new TypeError(`Expected each of the ${description} once`);
  }
  return parsed;
}

function lineRequest(value: unknown): TableLineRequest {
  const request = record(value, 'a line of a check');
  return { orderId: uuid(request.orderId, 'a check'), lineId: uuid(request.lineId, 'a line') };
}

/** @throws TypeError if the request is malformed */
export function parseOpenTableRequest(value: unknown): OpenTableRequest {
  const request = record(value, 'a table to open');
  return { tableId: uuid(request.tableId, 'a table'), covers: integer(request.covers, 1, MAX_COVERS, 'the covers') };
}

/** @throws TypeError if the request is malformed */
export function parseAddTableLineRequest(value: unknown): AddTableLineRequest {
  const request = record(value, 'a dish to add');
  return {
    orderId: uuid(request.orderId, 'a check'),
    productId: uuid(request.productId, 'a product'),
    quantityMilli: integer(request.quantityMilli, 1, MAX_QUANTITY_MILLI, 'a quantity in thousandths'),
    modifierOptionIds: uuids(request.modifierOptionIds ?? [], MAX_MODIFIER_OPTIONS, 'options'),
    note: optionalText(request.note, MAX_LINE_NOTE_LENGTH, 'a note'),
  };
}

/** @throws TypeError if the request is malformed or has no reason */
export function parseVoidTableLineRequest(value: unknown): VoidTableLineRequest {
  const reason = optionalText(record(value, 'a line to void').reason, MAX_VOID_REASON_LENGTH, 'a reason');
  if (reason === null) {
    throw new TypeError('Expected a reason to void a line');
  }
  return { ...lineRequest(value), reason };
}

/** @throws TypeError if the request is malformed */
export function parseSplitTableLineRequest(value: unknown): SplitTableLineRequest {
  return { ...lineRequest(value), quantityMilli: integer(record(value, 'a line to split').quantityMilli, 1, MAX_QUANTITY_MILLI, 'a quantity in thousandths') };
}

/** @throws TypeError if the request is malformed */
export function parseMoveTableRequest(value: unknown): MoveTableRequest {
  const request = record(value, 'a check to move');
  return { orderId: uuid(request.orderId, 'a check'), tableId: uuid(request.tableId, 'a table') };
}

/** @throws TypeError if the request is malformed */
export function parseMergeTablesRequest(value: unknown): MergeTablesRequest {
  const request = record(value, 'two checks to join');
  return { orderId: uuid(request.orderId, 'a check'), intoOrderId: uuid(request.intoOrderId, 'a check') };
}

/** @throws TypeError if the request is malformed */
export function parsePrepareTableChargeRequest(value: unknown): PrepareTableChargeRequest {
  const request = record(value, 'a check to charge');
  return { orderId: uuid(request.orderId, 'a check'), lineIds: uuids(request.lineIds ?? [], MAX_SALE_LINES, 'lines') };
}

/** @throws TypeError if the request is malformed or the path is not a shared printer */
export function parseSetStationPrinterRequest(value: unknown): SetStationPrinterRequest {
  const request = record(value, 'a printer of a station');
  const path = optionalText(request.sharePath, 200, 'a shared printer');
  if (path !== null && !SHARE_PATH.test(path)) {
    throw new TypeError('Expected a shared printer such as \\\\localhost\\COCINA');
  }
  return { stationId: uuid(request.stationId, 'a station'), sharePath: path };
}

/**
 * Answers the screen «Mesas» (F4-19, ADR 0157). Every channel needs a person signed in; choosing a printer needs an
 * owner, which the book checks.
 *
 * @param answerSignedIn registers a channel that only answers a person signed in
 * @param book the tables of this register
 */
export function registerDiningHandlers(answerSignedIn: AnswerSignedIn, book: DiningBook): void {
  answerSignedIn(DINING_CHANNELS.overview, () => book.overview());
  answerSignedIn(DINING_CHANNELS.pharmacyEnabled, () => book.pharmacyEnabled());
  answerSignedIn(DINING_CHANNELS.check, (orderId) => book.check(uuid(orderId, 'a check')));
  answerSignedIn(DINING_CHANNELS.open, (request) => book.open(parseOpenTableRequest(request)));
  answerSignedIn(DINING_CHANNELS.addLine, (request) => book.addLine(parseAddTableLineRequest(request)));
  answerSignedIn(DINING_CHANNELS.removeLine, (request) => book.removeLine(lineRequest(request)));
  answerSignedIn(DINING_CHANNELS.voidLine, (request) => book.voidLine(parseVoidTableLineRequest(request)));
  answerSignedIn(DINING_CHANNELS.splitLine, (request) => book.splitLine(parseSplitTableLineRequest(request)));
  answerSignedIn(DINING_CHANNELS.sendToKitchen, (orderId) => book.sendToKitchen(uuid(orderId, 'a check')));
  answerSignedIn(DINING_CHANNELS.move, (request) => book.move(parseMoveTableRequest(request)));
  answerSignedIn(DINING_CHANNELS.merge, (request) => book.merge(parseMergeTablesRequest(request)));
  answerSignedIn(DINING_CHANNELS.cancel, (orderId) => book.cancel(uuid(orderId, 'a check')));
  answerSignedIn(DINING_CHANNELS.prepareCharge, (request) => book.prepareCharge(parsePrepareTableChargeRequest(request)));
  answerSignedIn(DINING_CHANNELS.setStationPrinter, (request) => book.setStationPrinter(parseSetStationPrinterRequest(request)));
}
