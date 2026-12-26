import {
  MAX_TRANSFER_LINES,
  MAX_TRANSFER_NOTE_LENGTH,
  TRANSFER_CHANNELS,
  type ReceiveTransferRequest,
  type ReceiveTransferResult,
  type SendTransferLine,
  type SendTransferRequest,
  type SendTransferResult,
  type TransfersOverview,
} from '../../shared/branches';
import type { AnswerSignedIn } from '../catalog-export/catalog-export-ipc';
import { parseProductId } from '../inventory/inventory-request';
import { parseOwnerPin } from '../products/product-request';
import { parseSerials, parseUuid } from '../purchasing/purchasing-request';
import type { TransferBook } from './transfer-book';

const MAX_QUANTITY_MILLI = 100_000_000;

function record(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function lines(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TRANSFER_LINES) {
    throw new TypeError(`Expected 1 to ${MAX_TRANSFER_LINES} lines`);
  }
  return value;
}

function quantity(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > MAX_QUANTITY_MILLI) {
    throw new TypeError('Expected a quantity in thousandths');
  }
  return value;
}

/**
 * Checks a note of a transfer: blank means none.
 *
 * @param value whatever crossed the bridge
 * @returns the trimmed note, or null
 * @throws TypeError if it is not text or too long
 */
export function parseTransferNote(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || value.length > MAX_TRANSFER_NOTE_LENGTH) {
    throw new TypeError(`Expected a note of at most ${MAX_TRANSFER_NOTE_LENGTH} characters`);
  }
  const note = value.trim();
  return note === '' ? null : note;
}

/**
 * Checks what the screen sends to dispatch goods to another branch.
 *
 * @param value whatever crossed the bridge
 * @returns the request
 * @throws TypeError if a field is missing or has the wrong type, or a product comes twice
 */
export function parseSendTransferRequest(value: unknown): SendTransferRequest {
  const request = record(value, 'a transfer to send');
  const parsed = lines(request.lines).map((entry): SendTransferLine => {
    const line = record(entry, 'a line to send');
    const serialNumbers = line.serialNumbers === undefined ? undefined : parseSerials(line.serialNumbers);
    return { productId: parseProductId(line.productId), quantityMilli: quantity(line.quantityMilli, 1), ...(serialNumbers === undefined ? {} : { serialNumbers }) };
  });
  if (new Set(parsed.map((line) => line.productId)).size !== parsed.length) {
    throw new TypeError('Expected each product once');
  }
  const pin = parseOwnerPin(request.ownerPin);
  return {
    destinationBranchId: parseUuid(request.destinationBranchId, 'a branch'),
    note: parseTransferNote(request.note),
    lines: parsed,
    ...(pin === undefined ? {} : { ownerPin: pin }),
  };
}

/**
 * Checks what the screen sends when goods arrive.
 *
 * @param value whatever crossed the bridge
 * @returns the request
 * @throws TypeError if a field is missing or has the wrong type
 */
export function parseReceiveTransferRequest(value: unknown): ReceiveTransferRequest {
  const request = record(value, 'a transfer to receive');
  return {
    transferId: parseUuid(request.transferId, 'a transfer'),
    note: parseTransferNote(request.note),
    lines: lines(request.lines).map((entry) => {
      const line = record(entry, 'a received line');
      return { lineId: parseUuid(line.lineId, 'a line of a transfer'), receivedMilli: quantity(line.receivedMilli, 0) };
    }),
  };
}

/**
 * Answers the screen «Traspasos» (F4-06, ADR 0151). Every channel needs a person signed in; sending also needs an owner,
 * which the book asks for.
 *
 * @param answerSignedIn registers a channel that only answers a person signed in
 * @param book the transfers of this register
 */
export function registerTransferHandlers(answerSignedIn: AnswerSignedIn, book: TransferBook): void {
  answerSignedIn(TRANSFER_CHANNELS.overview, (): TransfersOverview => book.overview());
  answerSignedIn(TRANSFER_CHANNELS.incomingCount, (): number => book.incomingCount());
  answerSignedIn(TRANSFER_CHANNELS.send, (request): SendTransferResult => book.send(parseSendTransferRequest(request)));
  answerSignedIn(TRANSFER_CHANNELS.receive, (request): ReceiveTransferResult => book.receive(parseReceiveTransferRequest(request)));
}
