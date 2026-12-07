import { DeviceError } from '../hardware/device-error';

import {
  ACCOUNT_CHANNELS,
  COLLECTED_METHODS,
  MAX_ACCOUNT_REFERENCE,
  MAX_LAYAWAY_REASON,
  type AccountPaymentRequest,
  type CollectedMethod,
  type CreateLayawayRequest,
  type CreditLimitRequest,
  type PrintStatementResult,
} from '../../shared/accounts';
import type { TicketDesign } from '../../shared/register-tools';
import { renderParts } from '../checkout/ticket/ticket';
import type { AccountBook } from '../customers/account-book';
import type { CustomerBook } from '../customers/customer-book';
import { composeStatementTicket } from '../customers/statement-ticket';
import type { PrinterProvider } from '../hardware/printer-provider';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { LayawayBook } from './layaway-book';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;
/** More lines than any counter layaway holds, so a runaway screen cannot ask for a huge one. */
const MAX_LAYAWAY_LINES = 200;

/** What the channels of the customer accounts and the layaways need (F2-08, F2-09, F2-10). */
export interface AccountServices {
  readonly accounts: AccountBook;
  readonly layaways: LayawayBook;
  readonly customers: Pick<CustomerBook, 'setCreditLimit'>;
  readonly printer: Pick<PrinterProvider, 'print'> & { isConfigured(): boolean };
  readonly ticketDesign: () => TicketDesign;
  readonly businessName: () => string;
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${what}`);
  }
  return value as Record<string, unknown>;
}

function id(value: unknown, what: string): string {
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw new TypeError(`Expected the UUIDv7 of ${what}`);
  }
  return value;
}

function cents(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Expected ${what} as whole cents`);
  }
  return value;
}

function method(value: unknown): CollectedMethod {
  if (!(COLLECTED_METHODS as readonly unknown[]).includes(value)) {
    throw new TypeError('Expected cash, transfer or card_manual');
  }
  return value as CollectedMethod;
}

function reference(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || value.length > MAX_ACCOUNT_REFERENCE) {
    throw new TypeError(`Expected a reference of at most ${String(MAX_ACCOUNT_REFERENCE)} characters`);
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

/**
 * Checks a payment on account that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request, with only the known fields
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseAccountPayment(value: unknown): AccountPaymentRequest {
  const body = record(value, 'a payment on account');
  return { customerId: id(body.customerId, 'a customer'), amountCents: cents(body.amountCents, 'the amount'), method: method(body.method), reference: reference(body.reference) };
}

/**
 * Checks a new credit limit that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseCreditLimit(value: unknown): CreditLimitRequest {
  const body = record(value, 'a credit limit');
  const revision = body.expectedRevision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new TypeError('Expected the revision of the customer');
  }
  return { customerId: id(body.customerId, 'a customer'), creditLimitCents: cents(body.creditLimitCents, 'the limit'), expectedRevision: revision, ...ownerPin(body.ownerPin) };
}

/**
 * Checks a new layaway that crossed the bridge. The prices are the ones on the screen; the book prices them again from
 * the catalog rules it shares with the sale.
 *
 * @param value whatever the screen sent
 * @returns the request
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseCreateLayaway(value: unknown): CreateLayawayRequest {
  const body = record(value, 'a layaway');
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > MAX_LAYAWAY_LINES) {
    throw new TypeError('Expected the lines of the layaway');
  }
  const lines = body.lines.map((line: unknown) => {
    const item = record(line, 'a line');
    const quantityMilli = cents(item.quantityMilli, 'the quantity');
    return { productId: id(item.productId, 'a product'), quantityMilli, unitPriceE4: cents(item.unitPriceE4, 'the unit price') };
  });
  return {
    customerId: id(body.customerId, 'a customer'),
    lines,
    depositCents: cents(body.depositCents, 'the deposit'),
    method: method(body.method),
    reference: reference(body.reference),
  };
}

/**
 * Registers the channels of the customer accounts and the layaways. Anyone signed in sells on credit, takes payments
 * and makes layaways; the books ask for the PIN of an owner to raise a limit, pass it, cancel or extend a layaway.
 *
 * @param answerSignedIn answers a channel only when somebody is signed in
 * @param services the books, the printer and how the tickets look
 */
export function registerAccountHandlers(answerSignedIn: AnswerSignedInWithUser, { accounts, layaways, customers, printer, ticketDesign, businessName }: AccountServices): void {
  answerSignedIn(ACCOUNT_CHANNELS.summary, (value) => accounts.summary(id(value, 'a customer')));
  answerSignedIn(ACCOUNT_CHANNELS.statement, (value) => accounts.statement(id(value, 'a customer')));
  answerSignedIn(ACCOUNT_CHANNELS.aging, () => accounts.aging());
  answerSignedIn(ACCOUNT_CHANNELS.recordPayment, (value, user) => accounts.recordPayment(parseAccountPayment(value), user));
  answerSignedIn(ACCOUNT_CHANNELS.setLimit, (value) => customers.setCreditLimit(parseCreditLimit(value)));
  answerSignedIn(ACCOUNT_CHANNELS.printStatement, async (value): Promise<PrintStatementResult> => {
    const statement = accounts.statement(id(value, 'a customer'));
    if (statement === null) {
      return { status: 'not_found' };
    }
    if (!printer.isConfigured()) {
      return { status: 'no_printer' };
    }
    const design = ticketDesign();
    try {
      await printer.print(renderParts(() => composeStatementTicket(statement, businessName(), design, new Date()), design, 1));
      return { status: 'printed' };
    } catch (error) {
      return { status: 'printer_failed', message: error instanceof DeviceError ? error.message : String(error) };
    }
  });

  answerSignedIn(ACCOUNT_CHANNELS.listLayaways, (value) => layaways.list(value === true));
  answerSignedIn(ACCOUNT_CHANNELS.createLayaway, (value, user) => layaways.create(parseCreateLayaway(value), user));
  answerSignedIn(ACCOUNT_CHANNELS.payLayaway, (value, user) => {
    const body = record(value, 'a layaway payment');
    return layaways.pay({ layawayId: id(body.layawayId, 'a layaway'), amountCents: cents(body.amountCents, 'the amount'), method: method(body.method), reference: reference(body.reference) }, user);
  });
  answerSignedIn(ACCOUNT_CHANNELS.deliverLayaway, (value, user) => layaways.deliver(id(value, 'a layaway'), user));
  answerSignedIn(ACCOUNT_CHANNELS.cancelLayaway, (value, user) => {
    const body = record(value, 'a cancellation');
    if (typeof body.reason !== 'string' || body.reason.length > MAX_LAYAWAY_REASON) {
      throw new TypeError('Expected the reason of the cancellation');
    }
    return layaways.cancel({ layawayId: id(body.layawayId, 'a layaway'), reason: body.reason, retainedCents: cents(body.retainedCents, 'what is kept'), ...ownerPin(body.ownerPin) }, user);
  });
  answerSignedIn(ACCOUNT_CHANNELS.extendLayaway, (value, user) => {
    const body = record(value, 'a new due date');
    if (typeof body.expiresOn !== 'string' || !ISO_DAY.test(body.expiresOn)) {
      throw new TypeError('Expected the new due date as YYYY-MM-DD');
    }
    return layaways.extend({ layawayId: id(body.layawayId, 'a layaway'), expiresOn: body.expiresOn, ...ownerPin(body.ownerPin) }, user);
  });
}
