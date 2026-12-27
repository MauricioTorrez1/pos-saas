import { MAX_MISC_NAME_LENGTH } from '../../shared/miscellaneous';
import type { ClaimCouponRequest, PaymentRequest, PendingSaleRequest, TableCheckToCharge } from '../../shared/pos-api';
import type { SalePrescription } from '../../shared/prescription';
import { MAX_UNIT_PRICE_E4 } from '../../shared/pricing';
import { MAX_SERIAL_LENGTH, MAX_TRACE_ENTRIES } from '../../shared/traceability';

/** More lines than any ticket at the counter, so a broken screen cannot make one request hold the main process. */
export const MAX_SALE_LINES = 500;

/** More transfers than a sale ever has, so a broken screen cannot make one request hold the main process. */
export const MAX_TRANSFERS = 10;

/** Longer than any bank reference. */
export const MAX_REFERENCE_LENGTH = 60;

/** Any UUID, in the lower case that `crypto.randomUUID` produces. */
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V7_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function requireMatch(value: unknown, pattern: RegExp, description: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, description: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`Expected ${description} as a positive integer`);
  }
  return value;
}

function requireRecord(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function requireSalePrice(value: unknown): number {
  const price = requirePositiveInteger(value, 'a price for this sale in ten-thousandths');
  if (price > MAX_UNIT_PRICE_E4) {
    throw new TypeError('Expected a price for this sale of at most one million pesos');
  }
  return price;
}

function parseLine(value: unknown): PendingSaleRequest['lines'][number] {
  const line = requireRecord(value, 'a sale line');
  if (line.miscellaneous !== undefined) {
    const item = requireRecord(line.miscellaneous, 'a miscellaneous item');
    if (typeof item.name !== 'string' || item.name.trim() === '' || item.name.length > MAX_MISC_NAME_LENGTH) {
      throw new TypeError(`Expected a description of at most ${MAX_MISC_NAME_LENGTH} characters`);
    }
    return {
      miscellaneous: { name: item.name.trim(), unitPriceE4: requirePositiveInteger(item.unitPriceE4, 'a unit price in ten-thousandths') },
      quantityMilli: requirePositiveInteger(line.quantityMilli, 'a quantity in thousandths'),
    };
  }
  return {
    productId: requireMatch(line.productId, UUID_V7_TEXT, 'the UUIDv7 of a product'),
    quantityMilli: requirePositiveInteger(line.quantityMilli, 'a quantity in thousandths'),
    ...(line.unitPriceE4 === undefined ? {} : { unitPriceE4: requirePositiveInteger(line.unitPriceE4, 'a unit price in ten-thousandths') }),
    ...(line.saleUnitPriceE4 === undefined ? {} : { saleUnitPriceE4: requireSalePrice(line.saleUnitPriceE4) }),
    ...(line.packagingId === undefined ? {} : { packagingId: requireMatch(line.packagingId, UUID_V7_TEXT, 'the UUIDv7 of a packaging') }),
    ...(line.serialNumbers === undefined ? {} : { serialNumbers: parseSerialNumbers(line.serialNumbers) }),
    ...(line.lotId === undefined ? {} : { lotId: requireMatch(line.lotId, UUID_V7_TEXT, 'the UUIDv7 of a lot') }),
    ...(line.modifierOptionIds === undefined ? {} : { modifierOptionIds: parseOptionIds(line.modifierOptionIds) }),
  };
}

/** More options than any product offers (ten groups of thirty at most, ADR 0152). */
export const MAX_MODIFIER_OPTIONS = 60;

/** The options chosen for a line; the sale checks them against the groups of the product. */
function parseOptionIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_MODIFIER_OPTIONS) {
    throw new TypeError(`Expected at most ${MAX_MODIFIER_OPTIONS} options`);
  }
  return value.map((optionId) => requireMatch(optionId, UUID_V7_TEXT, 'the UUIDv7 of an option'));
}

/** One serial per piece of a line: never more than a line holds, each one as long as a label allows. */
function parseSerialNumbers(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TRACE_ENTRIES) {
    throw new TypeError(`Expected at most ${MAX_TRACE_ENTRIES} serial numbers`);
  }
  return value.map((serial) => {
    if (typeof serial !== 'string' || serial.trim() === '' || serial.length > MAX_SERIAL_LENGTH) {
      throw new TypeError(`Expected a serial number of 1 to ${MAX_SERIAL_LENGTH} characters`);
    }
    return serial;
  });
}

function parseLines(value: unknown): PendingSaleRequest['lines'] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SALE_LINES) {
    throw new TypeError(`Expected between 1 and ${MAX_SALE_LINES} sale lines`);
  }
  return value.map(parseLine);
}

/**
 * Checks what the screen sent, because the database must not depend on the screen being right.
 *
 * @param value whatever crossed the bridge
 * @returns a request with only the known fields
 * @throws TypeError if any field is missing or malformed
 */
export function parsePendingSaleRequest(value: unknown): PendingSaleRequest {
  const request = requireRecord(value, 'a sale request');
  const { ownerPin } = request;
  if (ownerPin !== undefined && (typeof ownerPin !== 'string' || ownerPin.length > 8)) {
    throw new TypeError('Expected the PIN of the owner as text of at most 8 characters');
  }
  return {
    idempotencyKey: requireMatch(request.idempotencyKey, UUID_TEXT, 'a UUID as the idempotency key'),
    lines: parseLines(request.lines),
    expectedTotalCents: requirePositiveInteger(request.expectedTotalCents, 'a total in cents'),
    ...(ownerPin === undefined ? {} : { ownerPin }),
    ...(request.customerId === undefined || request.customerId === null
      ? {}
      : { customerId: requireMatch(request.customerId, UUID_V7_TEXT, 'the UUIDv7 of a customer') }),
    ...(request.ageConfirmed === true ? { ageConfirmed: true } : {}),
    ...(request.couponRedemptionId === undefined || request.couponRedemptionId === null
      ? {}
      : { couponRedemptionId: requireMatch(request.couponRedemptionId, UUID_V7_TEXT, 'the UUIDv7 of a coupon use') }),
    ...(request.prescription === undefined || request.prescription === null ? {} : { prescription: parsePrescription(request.prescription) }),
    ...(request.tableCheck === undefined || request.tableCheck === null ? {} : { tableCheck: parseTableCheck(request.tableCheck) }),
  };
}

function requireText(value: unknown, maxLength: number, description: string): string {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`Expected ${description} of at most ${maxLength} characters`);
  }
  return value;
}

/** The prescription as the cashier typed it; the sale checks what it says and answers with a message (F4-21). */
function parsePrescription(value: unknown): SalePrescription {
  const prescription = requireRecord(value, 'a prescription');
  if (typeof prescription.retained !== 'boolean') {
    throw new TypeError('Expected whether the prescription is retained');
  }
  return {
    doctorName: requireText(prescription.doctorName, 200, 'the name of the doctor'),
    doctorLicense: requireText(prescription.doctorLicense, 20, 'the license of the doctor'),
    issuedOn: requireText(prescription.issuedOn, 10, 'the day of the prescription'),
    ...(prescription.folio === undefined || prescription.folio === null ? {} : { folio: requireText(prescription.folio, 60, 'the folio of the prescription') }),
    retained: prescription.retained,
  };
}

/** The check of a table and the lines of it a sale charges (F4-19). */
function parseTableCheck(value: unknown): TableCheckToCharge {
  const check = requireRecord(value, 'the check of a table');
  if (!Array.isArray(check.lineIds) || check.lineIds.length === 0 || check.lineIds.length > MAX_SALE_LINES) {
    throw new TypeError(`Expected between 1 and ${MAX_SALE_LINES} lines of the check`);
  }
  const lineIds = check.lineIds.map((lineId) => requireMatch(lineId, UUID_V7_TEXT, 'the UUIDv7 of a line of the check'));
  if (new Set(lineIds).size !== lineIds.length) {
    throw new TypeError('Expected each line of the check once');
  }
  return { orderId: requireMatch(check.orderId, UUID_V7_TEXT, 'the UUIDv7 of a check'), lineIds };
}

/** Longest code the screen may send: codes have at most 24 characters, and the spaces around them are trimmed. */
const MAX_TYPED_COUPON_CODE_LENGTH = 40;

/**
 * Checks what the screen sent to claim a coupon (F3-15). The code itself is checked by the coupon desk, which answers a
 * bad one with a message for the cashier.
 *
 * @param value what came over IPC
 * @returns the request
 * @throws TypeError if it is not a code of at most 40 characters and an optional UUIDv7 of a customer
 */
export function parseClaimCouponRequest(value: unknown): ClaimCouponRequest {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Expected a coupon claim');
  }
  const request = value as Record<string, unknown>;
  if (typeof request.code !== 'string' || request.code.length > MAX_TYPED_COUPON_CODE_LENGTH) {
    throw new TypeError(`Expected a coupon code of at most ${MAX_TYPED_COUPON_CODE_LENGTH} characters`);
  }
  return {
    code: request.code,
    ...(request.customerId === undefined || request.customerId === null
      ? {}
      : { customerId: requireMatch(request.customerId, UUID_V7_TEXT, 'the UUIDv7 of a customer') }),
  };
}

/**
 * Checks the use of a coupon the screen gives back.
 *
 * @param value what came over IPC
 * @returns the UUIDv7 of the use
 * @throws TypeError if it is not a UUIDv7
 */
export function parseCouponRedemptionId(value: unknown): string {
  return requireMatch(value, UUID_V7_TEXT, 'the UUIDv7 of a coupon use');
}

/**
 * Checks the id of a sale that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the id
 * @throws TypeError if it is not a UUIDv7
 */
export function parseSaleId(value: unknown): string {
  return requireMatch(value, UUID_V7_TEXT, 'the UUIDv7 of a sale');
}

function requireNonNegativeInteger(value: unknown, description: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Expected ${description} as a non-negative integer`);
  }
  return value;
}

function parseTransfer(value: unknown): PaymentRequest['transfers'][number] {
  const transfer = requireRecord(value, 'a transfer or a card payment');
  const { reference } = transfer;
  if (typeof reference !== 'string' || reference.length > MAX_REFERENCE_LENGTH) {
    throw new TypeError(`Expected a transfer reference of at most ${MAX_REFERENCE_LENGTH} characters`);
  }
  return { amountCents: requirePositiveInteger(transfer.amountCents, 'a transfer amount in cents'), reference };
}

function parseTransfers(value: unknown): PaymentRequest['transfers'] {
  if (!Array.isArray(value) || value.length > MAX_TRANSFERS) {
    throw new TypeError(`Expected at most ${MAX_TRANSFERS} transfers or card payments`);
  }
  return value.map(parseTransfer);
}

/**
 * Checks how the screen says a sale was paid, because the database must not depend on the screen being right.
 *
 * @param value whatever crossed the bridge
 * @returns a request with only the known fields
 * @throws TypeError if any field is missing or malformed
 */
export function parsePaymentRequest(value: unknown): PaymentRequest {
  const request = requireRecord(value, 'a payment request');
  const transfers = parseTransfers(request.transfers);
  return {
    saleId: parseSaleId(request.saleId),
    cashReceivedCents: requireNonNegativeInteger(request.cashReceivedCents, 'the cash received in cents'),
    transfers,
    // Only when the screen sent them, so a request without cards stays the same as before.
    ...(request.cards === undefined ? {} : { cards: parseTransfers(request.cards) }),
    ...(request.accountCents === undefined || request.accountCents === 0
      ? {}
      : { accountCents: requireNonNegativeInteger(request.accountCents, 'the part on credit in cents') }),
    ...(request.pointsCents === undefined || request.pointsCents === 0
      ? {}
      : { pointsCents: requireNonNegativeInteger(request.pointsCents, 'the part paid with points in cents') }),
    ...(typeof request.ownerPin === 'string' && request.ownerPin !== '' && request.ownerPin.length <= 8 ? { ownerPin: request.ownerPin } : {}),
  };
}