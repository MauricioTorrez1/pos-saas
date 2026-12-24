import { ticketLineWidth, type TicketDesign } from '../../shared/register-tools';
import {
  isRepairStatus,
  REPAIR_CHANNELS,
  REPAIR_FILTERS,
  type ChangeRepairStatusRequest,
  type ChangeRepairStatusResult,
  type CreateRepairRequest,
  type CreateRepairResult,
  type DeliverRepairRequest,
  type DeliverRepairResult,
  type PrintRepairResult,
  type RepairFilter,
  type RepairOrder,
  type RepairSearch,
  type RepairSummary,
  type UseRepairPartRequest,
  type UseRepairPartResult,
} from '../../shared/repairs';
import { renderParts } from '../checkout/ticket/ticket';
import { DeviceError } from '../hardware/device-error';
import type { PrinterProvider } from '../hardware/printer-provider';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { RepairBook } from './repair-book';
import { composeRepairDeliveryTicket, composeRepairTicket } from './repair-ticket';

/** The longest text the bridge takes; the book checks the real limits and answers in words. */
const MAX_FIELD_LENGTH = 600;
const MAX_ID_LENGTH = 64;

/** What the repairs need besides the book: the ticket printer and how the ticket looks. */
export interface RepairServices {
  readonly book: RepairBook;
  readonly printer: Pick<PrinterProvider, 'print'> & { isConfigured(): boolean };
  readonly ticketDesign: () => TicketDesign;
  readonly businessName: () => string;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new TypeError('Expected the id of a repair order');
  }
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_FIELD_LENGTH) {
    throw new TypeError(`Expected a text of at most ${String(MAX_FIELD_LENGTH)} characters`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  return value === null || value === undefined ? null : text(value);
}

function optionalCents(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number') {
    throw new TypeError('Expected an amount in cents');
  }
  return value;
}

/**
 * Reads a new order as the screen sent it.
 *
 * @param value anything
 * @returns the request
 * @throws TypeError if it is not shaped as one
 */
export function parseCreateRepairRequest(value: unknown): CreateRepairRequest {
  const fields = record(value);
  const depositCents = optionalCents(fields.depositCents) ?? 0;
  return {
    idempotencyKey: requireId(fields.idempotencyKey),
    customerId: fields.customerId === null || fields.customerId === undefined ? null : requireId(fields.customerId),
    customerName: text(fields.customerName),
    customerPhone: text(fields.customerPhone),
    device: text(fields.device),
    serialNumber: optionalText(fields.serialNumber),
    accessories: optionalText(fields.accessories),
    reportedFault: text(fields.reportedFault),
    condition: optionalText(fields.condition),
    estimateCents: optionalCents(fields.estimateCents),
    depositCents,
  };
}

/**
 * Reads a change of state as the screen sent it.
 *
 * @param value anything
 * @returns the request
 * @throws TypeError if it is not shaped as one
 */
export function parseChangeRepairStatusRequest(value: unknown): ChangeRepairStatusRequest {
  const { orderId, fromStatus, toStatus, estimateCents, note, ownerPin } = record(value);
  if (!isRepairStatus(fromStatus) || !isRepairStatus(toStatus)) {
    throw new TypeError('Expected the states of a repair');
  }
  const pin = optionalText(ownerPin);
  return {
    orderId: requireId(orderId),
    fromStatus,
    toStatus,
    estimateCents: optionalCents(estimateCents),
    note: optionalText(note),
    ...(pin === null ? {} : { ownerPin: pin }),
  };
}

function whole(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`Expected ${what} as a whole number`);
  }
  return value;
}

/**
 * Reads a spare part as the screen sent it.
 *
 * @param value anything
 * @returns the request
 * @throws TypeError if it is not shaped as one
 */
export function parseUseRepairPartRequest(value: unknown): UseRepairPartRequest {
  const { orderId, idempotencyKey, productId, quantityMilli } = record(value);
  return {
    orderId: requireId(orderId),
    idempotencyKey: requireId(idempotencyKey),
    productId: requireId(productId),
    quantityMilli: whole(quantityMilli, 'a quantity in thousandths'),
  };
}

/**
 * Reads a delivery as the screen sent it.
 *
 * @param value anything
 * @returns the request
 * @throws TypeError if it is not shaped as one
 */
export function parseDeliverRepairRequest(value: unknown): DeliverRepairRequest {
  const { orderId, totalCents, warrantyDays, note } = record(value);
  return {
    orderId: requireId(orderId),
    totalCents: whole(totalCents, 'an amount in cents'),
    warrantyDays: whole(warrantyDays, 'the days of warranty'),
    note: optionalText(note),
  };
}

/**
 * Reads a search of the list.
 *
 * @param value anything
 * @returns the search
 * @throws TypeError if it is not shaped as one
 */
export function parseRepairSearch(value: unknown): RepairSearch {
  const { text: query, filter } = record(value);
  if (typeof query !== 'string' || query.length > 100 || !(REPAIR_FILTERS as readonly unknown[]).includes(filter)) {
    throw new TypeError('Expected a text and a filter to search for');
  }
  return { text: query, filter: filter as RepairFilter };
}

/** The receipt an order prints now: the one of its delivery once it was delivered, or the one of its reception. */
function composeReceipt(order: RepairOrder, businessName: string, design: TicketDesign, isReprint: boolean): ReturnType<typeof composeRepairTicket> {
  return order.delivery === null
    ? composeRepairTicket(order, businessName, design, isReprint)
    : composeRepairDeliveryTicket(order, order.delivery, businessName, design, isReprint);
}

function center(line: string, width: number): string {
  const length = [...line].length;
  return length >= width ? line : `${' '.repeat(Math.floor((width - length) / 2))}${line}`;
}

/**
 * Registers the channels of the repairs. Anyone signed in receives, moves, finds and prints orders; the book decides who
 * may cancel one.
 *
 * @param answerSignedIn registers a channel that needs a person signed in
 * @param services the book, the printer and the design of the ticket
 */
export function registerRepairHandlers(answerSignedIn: AnswerSignedInWithUser, { book, printer, ticketDesign, businessName }: RepairServices): void {
  const requireOrder = (orderId: string): RepairOrder => {
    const order = book.get(orderId);
    if (order === null) {
      throw new TypeError('No repair order has that id');
    }
    return order;
  };

  answerSignedIn(REPAIR_CHANNELS.list, (value): RepairSummary[] => book.list(parseRepairSearch(value)));
  answerSignedIn(REPAIR_CHANNELS.get, (value): RepairOrder | null => book.get(requireId(value)));
  answerSignedIn(REPAIR_CHANNELS.create, (value, user): CreateRepairResult => book.create(parseCreateRepairRequest(value), user));
  answerSignedIn(REPAIR_CHANNELS.changeStatus, (value, user): ChangeRepairStatusResult => book.changeStatus(parseChangeRepairStatusRequest(value), user));
  answerSignedIn(REPAIR_CHANNELS.usePart, (value, user): UseRepairPartResult => book.usePart(parseUseRepairPartRequest(value), user));
  answerSignedIn(REPAIR_CHANNELS.deliver, (value, user): DeliverRepairResult => book.deliver(parseDeliverRepairRequest(value), user));
  answerSignedIn(REPAIR_CHANNELS.preview, (value): string[] => {
    const order = requireOrder(requireId(value));
    const design = ticketDesign();
    return composeReceipt(order, businessName(), design, order.timesPrinted > 0).map((part) =>
      part.align === 'center' ? center(part.text, ticketLineWidth(design, part.big)) : part.text,
    );
  });
  answerSignedIn(REPAIR_CHANNELS.print, async (value, user): Promise<PrintRepairResult> => {
    const orderId = requireId(value);
    requireOrder(orderId);
    if (!printer.isConfigured()) {
      return { status: 'no_printer' };
    }
    const printed = book.recordPrint(orderId, user.id)!;
    const design = ticketDesign();
    try {
      await printer.print(renderParts(() => composeReceipt(printed.order, businessName(), design, printed.isReprint), design, 1));
      return { status: 'printed' };
    } catch (error) {
      return { status: 'failed', message: error instanceof DeviceError ? error.message : String(error) };
    }
  });
}
