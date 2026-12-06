import {
  CUSTOMER_CHANNELS,
  MAX_CUSTOMER_EMAIL_LENGTH,
  MAX_CUSTOMER_NAME_LENGTH,
  MAX_CUSTOMER_NOTES_LENGTH,
  MAX_LEGAL_NAME_LENGTH,
  type CustomerFiscal,
  type CustomerSummary,
  type EraseCustomerRequest,
  type EraseCustomerResult,
  type ReadCustomerRequest,
  type ReadCustomerResult,
  type SaveCustomerRequest,
  type SaveCustomerResult,
} from '../../shared/customers';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { CustomerBook } from './customer-book';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** Room for spaces around what is typed; the book applies the real limits and answers field by field. */
const SLACK = 40;

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${what}`);
  }
  return value as Record<string, unknown>;
}

function customerId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw new TypeError('Expected the UUIDv7 of a customer');
  }
  return value;
}

function text(value: unknown, limit: number, what: string): string {
  if (typeof value !== 'string' || value.length > limit + SLACK) {
    throw new TypeError(`Expected ${what} as a text`);
  }
  return value;
}

function optionalText(value: unknown, limit: number, what: string): string | null {
  return value === null || value === undefined ? null : text(value, limit, what);
}

function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError('Expected the revision of the customer');
  }
  return value;
}

function ownerPin(value: unknown): { ownerPin?: string } {
  if (value === undefined || value === null || value === '') {
    return {};
  }
  if (typeof value !== 'string' || value.length > 8) {
    throw new TypeError('Expected the PIN of an owner as text of at most 8 characters');
  }
  return { ownerPin: value };
}

function fiscal(value: unknown): CustomerFiscal | null {
  if (value === null || value === undefined) {
    return null;
  }
  const body = record(value, 'the fiscal data');
  return {
    rfc: text(body.rfc ?? '', 13, 'the RFC'),
    legalName: text(body.legalName ?? '', MAX_LEGAL_NAME_LENGTH, 'the legal name'),
    taxRegime: text(body.taxRegime ?? '', 3, 'the tax regime'),
    postalCode: text(body.postalCode ?? '', 5, 'the postal code'),
    cfdiUse: text(body.cfdiUse ?? '', 4, 'the CFDI use'),
  };
}

/**
 * Checks a save request that crossed the bridge, keeping only the known fields.
 *
 * @param value whatever the screen sent
 * @returns the request
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseSaveCustomerRequest(value: unknown): SaveCustomerRequest {
  const body = record(value, 'a customer');
  if (typeof body.isActive !== 'boolean') {
    throw new TypeError('Expected whether the customer is active');
  }
  const isNew = body.customerId === undefined || body.customerId === null;
  return {
    name: text(body.name, MAX_CUSTOMER_NAME_LENGTH, 'the name'),
    phone: optionalText(body.phone, 20, 'the phone'),
    email: optionalText(body.email, MAX_CUSTOMER_EMAIL_LENGTH, 'the e-mail'),
    fiscal: fiscal(body.fiscal),
    notes: optionalText(body.notes, MAX_CUSTOMER_NOTES_LENGTH, 'the notes'),
    isActive: body.isActive,
    ...(isNew
      ? { privacyAccepted: body.privacyAccepted === true }
      : { customerId: customerId(body.customerId), expectedRevision: revision(body.expectedRevision) }),
    ...ownerPin(body.ownerPin),
  };
}

/**
 * Registers the customer channels. Anyone signed in searches and adds; the book asks for the owner to read the personal
 * data, to change and to erase.
 *
 * @param answerSignedIn answers a channel only when somebody is signed in
 * @param book the customers
 */
export function registerCustomerHandlers(answerSignedIn: AnswerSignedInWithUser, book: CustomerBook): void {
  answerSignedIn(CUSTOMER_CHANNELS.search, (value): CustomerSummary[] => {
    const body = record(value, 'a search');
    return book.search(text(body.query ?? '', MAX_CUSTOMER_NAME_LENGTH, 'the search'), body.includeInactive === true);
  });
  answerSignedIn(CUSTOMER_CHANNELS.summary, (value): CustomerSummary | null => book.summary(customerId(value)));
  answerSignedIn(CUSTOMER_CHANNELS.read, (value): ReadCustomerResult => {
    const body = record(value, 'a customer to read');
    const request: ReadCustomerRequest = { customerId: customerId(body.customerId), ...ownerPin(body.ownerPin) };
    return book.read(request);
  });
  answerSignedIn(CUSTOMER_CHANNELS.save, (value): SaveCustomerResult => book.save(parseSaveCustomerRequest(value)));
  answerSignedIn(CUSTOMER_CHANNELS.erase, (value): EraseCustomerResult => {
    const body = record(value, 'a customer to erase');
    const request: EraseCustomerRequest = {
      customerId: customerId(body.customerId),
      expectedRevision: revision(body.expectedRevision),
      ...ownerPin(body.ownerPin),
    };
    return book.erase(request);
  });
}
