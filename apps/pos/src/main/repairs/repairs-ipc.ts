import type { PaymentTender, TransferTender } from '../../shared/payment-plan';
import { ticketLineWidth, type TicketDesign } from '../../shared/register-tools';
import {
  isRepairStatus,
  REPAIR_CHANNELS,
  REPAIR_FILTERS,
  type ChangeRepairStatusRequest,
  type ChangeRepairStatusResult,
  type ClaimWarrantyRequest,
  type ClaimWarrantyResult,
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
import type { CardFolioBook } from '../local-store/card-folio-book';
import {
  MAX_REPAIR_PHOTO_BYTES,
  REPAIR_PHOTO_CHANNELS,
  REPAIR_PHOTO_TYPES,
  type AddRepairPhotoRequest,
  type AddRepairPhotoResult,
  type RepairPhotoSummary,
  type RepairPhotoType,
} from '../../shared/repair-photos';
import type { RepairBook } from './repair-book';
import type { RepairPhotoBook } from './repair-photo-book';
import { composeRepairDeliveryTicket, composeRepairTicket } from './repair-ticket';

/** The longest text the bridge takes; the book checks the real limits and answers in words. */
const MAX_FIELD_LENGTH = 600;
const MAX_ID_LENGTH = 64;

/** What the repairs need besides the book: the ticket printer and how the ticket looks. */
export interface RepairServices {
  readonly book: RepairBook;
  /** The local folios of the cards, to show the next one before charging a delivery by card (F2-23b). */
  readonly cardFolios: Pick<CardFolioBook, 'peek'>;
  readonly printer: Pick<PrinterProvider, 'print'> & { isConfigured(): boolean };
  readonly ticketDesign: () => TicketDesign;
  readonly businessName: () => string;
  /** The photos of the orders (F2-18, ADR 0164); without it the screen shows no photos. */
  readonly photos?: Pick<RepairPhotoBook, 'add' | 'list' | 'read'>;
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
  const { orderId, totalCents, warrantyDays, note, payment } = record(value);
  return {
    orderId: requireId(orderId),
    totalCents: whole(totalCents, 'an amount in cents'),
    warrantyDays: whole(warrantyDays, 'the days of warranty'),
    note: optionalText(note),
    ...(payment === undefined || payment === null ? {} : { payment: parseTender(payment) }),
  };
}

/** The most cards or transfers one delivery takes. */
const MAX_TENDERS = 5;
const MAX_REFERENCE_LENGTH = 60;

/**
 * Reads how the balance of a delivery is paid, as the payment form sends it (F2-23b). The book checks that it adds up.
 *
 * @param value the cash received, the cards and the transfers
 * @returns the tender
 * @throws TypeError if an amount is not a whole number of cents or a list is too long
 */
function parseTender(value: unknown): PaymentTender {
  const { cashReceivedCents, transfers, cards } = record(value);
  const cash = whole(cashReceivedCents, 'the cash received in cents');
  if (cash < 0) {
    throw new TypeError('Expected the cash received in cents');
  }
  return { cashReceivedCents: cash, transfers: tenders(transfers), cards: tenders(cards) };
}

function tenders(value: unknown): TransferTender[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_TENDERS) {
    throw new TypeError(`Expected at most ${String(MAX_TENDERS)} cards or transfers`);
  }
  return value.map((item) => {
    const { amountCents, reference } = record(item);
    const amount = whole(amountCents, 'an amount in cents');
    if (amount <= 0 || typeof reference !== 'string' || reference.length > MAX_REFERENCE_LENGTH) {
      throw new TypeError('Expected a card or a transfer with its amount and reference');
    }
    return { amountCents: amount, reference };
  });
}

/**
 * Reads a warranty claim (F2-25) sent by the screen.
 *
 * @param value the delivered order, the fault, the condition, and whether an owner opens it anyway
 * @returns the request
 * @throws TypeError if a field is missing or too long
 */
export function parseClaimWarrantyRequest(value: unknown): ClaimWarrantyRequest {
  const { idempotencyKey, originalOrderId, reportedFault, condition, override, ownerPin } = record(value);
  const pin = optionalText(ownerPin);
  return {
    idempotencyKey: requireId(idempotencyKey),
    originalOrderId: requireId(originalOrderId),
    reportedFault: text(reportedFault),
    condition: optionalText(condition),
    override: override === true,
    ...(pin === null ? {} : { ownerPin: pin }),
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
 * Reads a photo as the screen sent it. The book checks its real type; here only the shape and the size are checked, so a
 * huge buffer never reaches the disk.
 *
 * @param value anything
 * @returns the request
 * @throws TypeError if it is not an order, a photo type and the bytes of a photo
 */
export function parseAddRepairPhotoRequest(value: unknown): AddRepairPhotoRequest {
  const { orderId, contentType, bytes } = record(value);
  if (!(REPAIR_PHOTO_TYPES as readonly unknown[]).includes(contentType)) {
    throw new TypeError('Expected a JPEG, PNG or WebP photo');
  }
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_REPAIR_PHOTO_BYTES) {
    throw new TypeError(`Expected the bytes of a photo of at most ${String(MAX_REPAIR_PHOTO_BYTES)} bytes`);
  }
  return { orderId: requireId(orderId), contentType: contentType as RepairPhotoType, bytes };
}

/**
 * Registers the channels of the repairs. Anyone signed in receives, moves, finds and prints orders; the book decides who
 * may cancel one.
 *
 * @param answerSignedIn registers a channel that needs a person signed in
 * @param services the book, the printer and the design of the ticket
 */
export function registerRepairHandlers(answerSignedIn: AnswerSignedInWithUser, { book, cardFolios, printer, ticketDesign, businessName, photos }: RepairServices): void {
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
  answerSignedIn(REPAIR_CHANNELS.claimWarranty, (value, user): ClaimWarrantyResult => book.claimWarranty(parseClaimWarrantyRequest(value), user));
  answerSignedIn(REPAIR_CHANNELS.peekCardFolio, (): string => cardFolios.peek());
  if (photos !== undefined) {
    answerSignedIn(REPAIR_PHOTO_CHANNELS.list, (value): RepairPhotoSummary[] => photos.list(requireId(value)));
    answerSignedIn(REPAIR_PHOTO_CHANNELS.add, (value, user): AddRepairPhotoResult => photos.add(parseAddRepairPhotoRequest(value), user));
    answerSignedIn(REPAIR_PHOTO_CHANNELS.read, (value): Uint8Array | null => photos.read(requireId(value)));
  }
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
