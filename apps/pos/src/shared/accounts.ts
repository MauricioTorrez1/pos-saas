/**
 * Customer accounts and layaways at the register (F2-08, F2-09, F2-10, ADR 0094): the types that cross the bridge and the
 * rules that the screen and the main process share. Money is always in integer cents.
 */

/** How a payment on account, a layaway deposit or a layaway refund came in or went out. */
export const COLLECTED_METHODS = ['cash', 'transfer', 'card_manual'] as const;

/** One of the ways money on account or on a layaway moves. */
export type CollectedMethod = (typeof COLLECTED_METHODS)[number];

/** The words the screen shows for each way to pay. */
export const COLLECTED_METHOD_WORDS: Readonly<Record<CollectedMethod, string>> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card_manual: 'Tarjeta (terminal aparte)',
};

/** A layaway needs at least this share of its total as the first payment. */
export const LAYAWAY_MIN_DEPOSIT_PERCENT = 10;

/** A layaway stops reserving its goods this many days after it was made, unless the owner extends it. */
export const LAYAWAY_DAYS = 30;

/** With a core, the balance counts as current only if the last download is this recent (ADR 0094). */
export const SYNC_FRESH_MS = 5 * 60 * 1000;

/** The longest reference of a transfer or folio of a card terminal. */
export const MAX_ACCOUNT_REFERENCE = 100;

/** The longest reason to cancel a layaway. */
export const MAX_LAYAWAY_REASON = 300;

/** One movement of the account of a customer; the ledger never changes. */
export interface AccountEntry {
  readonly id: string;
  readonly kind: 'charge' | 'payment' | 'refund';
  readonly amountCents: number;
  readonly occurredAt: string;
  /** The folio of the sale of a charge or refund, when this register has the sale. */
  readonly saleFolio: number | null;
  readonly method: CollectedMethod | null;
  readonly reference: string | null;
}

/** What a customer owes, by age of the oldest charges that payments have not covered. */
export interface AgingBuckets {
  readonly upTo30Cents: number;
  readonly upTo60Cents: number;
  readonly upTo90Cents: number;
  readonly over90Cents: number;
}

/** The credit of one customer as the screen shows it. */
export interface AccountSummary {
  readonly customerId: string;
  readonly name: string;
  /** The revision of the customer, which a change of the limit names (F2-04). */
  readonly revision: number;
  readonly creditLimitCents: number;
  /** Charges less payments and refunds. */
  readonly balanceCents: number;
  /** What can still be sold on credit without the owner; never negative. */
  readonly availableCents: number;
  readonly buckets: AgingBuckets;
}

/** The statement of a customer: every movement with the running balance. */
export interface AccountStatement extends AccountSummary {
  readonly lines: readonly (AccountEntry & { readonly balanceCents: number })[];
}

/** One customer who owes something, for the aging report. */
export interface AgingRow {
  readonly customerId: string;
  readonly name: string;
  readonly phone: string | null;
  readonly creditLimitCents: number;
  readonly balanceCents: number;
  readonly buckets: AgingBuckets;
  readonly overLimit: boolean;
}

/** The aging of every balance at this register. */
export interface AgingReport {
  readonly asOf: string;
  readonly rows: readonly AgingRow[];
  readonly totals: AgingBuckets;
}

/** Why the owner's approval was not given; the same shapes as the other owner actions. */
export type OwnerRefused =
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string };

/** A payment on account to record. */
export interface AccountPaymentRequest {
  readonly customerId: string;
  readonly amountCents: number;
  readonly method: CollectedMethod;
  readonly reference: string | null;
}

/** What recording a payment on account did. */
export type AccountPaymentResult =
  | { readonly status: 'recorded'; readonly paymentId: string; readonly balanceCents: number }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not_found' }
  | { readonly status: 'cash_closed' };

/** A new credit limit, which only an owner sets. */
export interface CreditLimitRequest {
  readonly customerId: string;
  readonly creditLimitCents: number;
  readonly expectedRevision: number;
  readonly ownerPin?: string;
}

/** What setting a credit limit did. */
export type CreditLimitResult =
  | { readonly status: 'saved'; readonly revision: number }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not_found' }
  | { readonly status: 'stale' }
  | OwnerRefused;

/** Why a sale on credit was refused before anything was saved. */
export type CreditRefusal =
  | { readonly status: 'credit_refused'; readonly reason: 'no_customer' | 'erased' }
  /** The sale passes the limit, or the balance may be old; the owner's PIN lets it through. */
  | {
      readonly status: 'credit_needs_owner';
      readonly reason: 'over_limit' | 'stale_balance';
      readonly balanceCents: number;
      readonly creditLimitCents: number;
      readonly ownerRefusal: OwnerRefused['status'] | null;
    };

/** A layaway as the screen lists it. Expired is computed from the date, never stored. */
export type LayawayStatus = 'open' | 'expired' | 'delivered' | 'cancelled';

/** One product of a layaway, at the price it was set aside with. */
export interface LayawayLine {
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantityMilli: number;
  readonly unitPriceE4: number;
  readonly totalCents: number;
}

/** One deposit, payment or refund of a layaway. */
export interface LayawayMovement {
  readonly id: string;
  readonly kind: 'payment' | 'refund';
  readonly method: CollectedMethod;
  readonly amountCents: number;
  readonly reference: string | null;
  readonly recordedAt: string;
}

/** A layaway with everything the screen needs. */
export interface Layaway {
  readonly id: string;
  readonly folio: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly totalCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly expiresOn: string;
  readonly createdAt: string;
  readonly status: LayawayStatus;
  readonly saleFolio: string | null;
  readonly lines: readonly LayawayLine[];
  readonly movements: readonly LayawayMovement[];
}

/** A new layaway from the lines of the sale on screen and the first payment. */
export interface CreateLayawayRequest {
  readonly customerId: string;
  readonly lines: readonly { readonly productId: string; readonly quantityMilli: number; readonly unitPriceE4: number }[];
  readonly depositCents: number;
  readonly method: CollectedMethod;
  readonly reference: string | null;
}

/** What creating a layaway did. */
export type CreateLayawayResult =
  | { readonly status: 'created'; readonly layaway: Layaway }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'cash_closed' };

/** A payment toward a layaway. */
export interface LayawayPaymentRequest {
  readonly layawayId: string;
  readonly amountCents: number;
  readonly method: CollectedMethod;
  readonly reference: string | null;
}

/** What a layaway action did. */
export type LayawayActionResult =
  | { readonly status: 'done'; readonly layaway: Layaway }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not_found' }
  | { readonly status: 'cash_closed' }
  | OwnerRefused;

/** The cancellation of a layaway: what the owner keeps is refunded from the rest in cash. */
export interface CancelLayawayRequest {
  readonly layawayId: string;
  readonly reason: string;
  readonly retainedCents: number;
  readonly ownerPin?: string;
}

/** A new expiry for a layaway, which only an owner sets. */
export interface ExtendLayawayRequest {
  readonly layawayId: string;
  readonly expiresOn: string;
  readonly ownerPin?: string;
}

/** What happened when the statement of a customer was sent to the ticket printer. */
export type PrintStatementResult =
  | { readonly status: 'printed' }
  | { readonly status: 'not_found' }
  | { readonly status: 'no_printer' }
  | { readonly status: 'printer_failed'; readonly message: string };

/** What the screen can ask about accounts. */
export interface AccountsApi {
  summary(customerId: string): Promise<AccountSummary | null>;
  statement(customerId: string): Promise<AccountStatement | null>;
  aging(): Promise<AgingReport>;
  recordPayment(request: AccountPaymentRequest): Promise<AccountPaymentResult>;
  setLimit(request: CreditLimitRequest): Promise<CreditLimitResult>;
  printStatement(customerId: string): Promise<PrintStatementResult>;
}

/** What the screen can ask about layaways. */
export interface LayawaysApi {
  list(includeClosed: boolean): Promise<Layaway[]>;
  create(request: CreateLayawayRequest): Promise<CreateLayawayResult>;
  pay(request: LayawayPaymentRequest): Promise<LayawayActionResult>;
  deliver(layawayId: string): Promise<LayawayActionResult>;
  cancel(request: CancelLayawayRequest): Promise<LayawayActionResult>;
  extend(request: ExtendLayawayRequest): Promise<LayawayActionResult>;
}

/** The bridge channels of accounts and layaways. */
export const ACCOUNT_CHANNELS = {
  summary: 'accounts:summary',
  statement: 'accounts:statement',
  aging: 'accounts:aging',
  recordPayment: 'accounts:record-payment',
  setLimit: 'accounts:set-limit',
  printStatement: 'accounts:print-statement',
  listLayaways: 'layaways:list',
  createLayaway: 'layaways:create',
  payLayaway: 'layaways:pay',
  deliverLayaway: 'layaways:deliver',
  cancelLayaway: 'layaways:cancel',
  extendLayaway: 'layaways:extend',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Adds up an account: charges less payments and refunds.
 *
 * @param entries the movements of one customer
 * @returns the balance in cents; negative only if the core sent payments this register never saw charged
 */
export function balanceOf(entries: readonly Pick<AccountEntry, 'kind' | 'amountCents'>[]): number {
  return entries.reduce((sum, { kind, amountCents }) => (kind === 'charge' ? sum + amountCents : sum - amountCents), 0);
}

/**
 * Sorts what a customer owes by age (F2-10). Payments and refunds pay the oldest charges first (FIFO); what is left of
 * each charge falls in the bucket of its age in days on `asOf`. The core runs the same rule in SQL.
 *
 * @param entries the movements of one customer, in any order
 * @param asOf the day the ages are counted to, as `YYYY-MM-DD`
 * @returns the four buckets in cents
 */
export function agingBuckets(entries: readonly Pick<AccountEntry, 'kind' | 'amountCents' | 'occurredAt'>[], asOf: string): AgingBuckets {
  const sorted = [...entries].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  let credits = sorted.filter(({ kind }) => kind !== 'charge').reduce((sum, { amountCents }) => sum + amountCents, 0);
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const buckets = { upTo30Cents: 0, upTo60Cents: 0, upTo90Cents: 0, over90Cents: 0 };
  for (const charge of sorted.filter(({ kind }) => kind === 'charge')) {
    const covered = Math.min(credits, charge.amountCents);
    credits -= covered;
    const open = charge.amountCents - covered;
    if (open === 0) {
      continue;
    }
    const ageDays = Math.floor((asOfMs - Date.parse(`${charge.occurredAt.slice(0, 10)}T00:00:00Z`)) / DAY_MS);
    if (ageDays <= 30) buckets.upTo30Cents += open;
    else if (ageDays <= 60) buckets.upTo60Cents += open;
    else if (ageDays <= 90) buckets.upTo90Cents += open;
    else buckets.over90Cents += open;
  }
  return buckets;
}

/**
 * Says whether a sale on credit can go through on its own, or needs the owner (ADR 0094).
 *
 * @param input the balance now, the limit, what the sale leaves on credit, and whether the balance is current
 * @returns `allowed`, or why the owner's PIN is needed
 */
export function creditDecision(input: {
  readonly balanceCents: number;
  readonly creditLimitCents: number;
  readonly amountCents: number;
  readonly balanceIsCurrent: boolean;
}): 'allowed' | 'over_limit' | 'stale_balance' {
  if (!input.balanceIsCurrent) {
    return 'stale_balance';
  }
  return input.balanceCents + input.amountCents > input.creditLimitCents ? 'over_limit' : 'allowed';
}

/**
 * The smallest first payment of a layaway: the minimum share of its total, rounded up to the cent.
 *
 * @param totalCents the total of the layaway
 * @returns the minimum deposit in cents
 */
export function minimumDeposit(totalCents: number): number {
  return Math.ceil((totalCents * LAYAWAY_MIN_DEPOSIT_PERCENT) / 100);
}

/**
 * Formats the folio of a layaway for the screen and the ticket.
 *
 * @param folio the number
 * @returns such as `A-0007`
 */
export function formatLayawayFolio(folio: number): string {
  return `A-${String(folio).padStart(4, '0')}`;
}
