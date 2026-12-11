import type { Unit } from '@pos-saas/money';

import type { UserRole } from './auth';
import type { OwnerRefusalResult } from './supplier-order';

/**
 * The order-day review (E1-70, ADR 0104): on the weekdays the owner chooses, the register asks to go through the products
 * that are at or below their minimum, one at a time, and «Sí, pedir» puts each one on the draft order of its supplier.
 */

/** The days of the week, Sunday first, as `Date.getUTCDay()` counts them. */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** A day of the week, 0 for Sunday to 6 for Saturday. */
export type Weekday = (typeof WEEKDAYS)[number];

/** How each day is written on the screen, Sunday first. */
export const WEEKDAY_LABELS: Readonly<Record<Weekday, string>> = {
  0: 'Domingo',
  1: 'Lunes',
  2: 'Martes',
  3: 'Miércoles',
  4: 'Jueves',
  5: 'Viernes',
  6: 'Sábado',
};

/** Who the register asks: only an owner, or whoever signs in. */
export const REVIEW_AUDIENCES = ['owner', 'everyone'] as const;
export type ReviewAudience = (typeof REVIEW_AUDIENCES)[number];

/** When it asks: as soon as the person signs in, or once the cash is open for the day. */
export const REVIEW_MOMENTS = ['sign_in', 'cash_open'] as const;
export type ReviewMoment = (typeof REVIEW_MOMENTS)[number];

/** The most suppliers that can have days of their own. */
export const MAX_SUPPLIER_SCHEDULES = 50;

/** The days one supplier is ordered from, besides the days of every supplier. */
export interface SupplierReviewDays {
  readonly supplierId: string;
  readonly weekdays: readonly Weekday[];
}

/** When the register asks for the review, and whom. */
export interface OrderReviewSchedule {
  /** The days every low product is reviewed. Empty means the register never asks on its own. */
  readonly weekdays: readonly Weekday[];
  /** Days of a single supplier, such as the day its salesperson comes: only its products are reviewed then. */
  readonly supplierDays: readonly SupplierReviewDays[];
  readonly audience: ReviewAudience;
  readonly moment: ReviewMoment;
}

/** The schedule of a register nobody set up: it never asks, and when it does it asks the owner once the cash is open. */
export const DEFAULT_ORDER_REVIEW_SCHEDULE: OrderReviewSchedule = { weekdays: [], supplierDays: [], audience: 'owner', moment: 'cash_open' };

/** Which products a day reviews: every low one, or only those of some suppliers. */
export type ReviewScope = { readonly kind: 'all' } | { readonly kind: 'suppliers'; readonly supplierIds: readonly string[] };

const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

function isWeekday(value: unknown): value is Weekday {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;
}

function isWeekdayList(value: unknown): value is readonly Weekday[] {
  return Array.isArray(value) && value.length <= WEEKDAYS.length && value.every(isWeekday) && new Set(value).size === value.length;
}

/**
 * Tells whether a value read from the store or sent by the screen is a schedule this version understands.
 *
 * @param value what was read
 * @returns true when every part is known and well formed
 */
export function isOrderReviewSchedule(value: unknown): value is OrderReviewSchedule {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const schedule = value as Record<string, unknown>;
  const supplierDays = schedule.supplierDays;
  return (
    isWeekdayList(schedule.weekdays) &&
    Array.isArray(supplierDays) &&
    supplierDays.length <= MAX_SUPPLIER_SCHEDULES &&
    supplierDays.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).supplierId === 'string' &&
        isWeekdayList((entry as Record<string, unknown>).weekdays),
    ) &&
    new Set(supplierDays.map((entry: { supplierId: string }) => entry.supplierId)).size === supplierDays.length &&
    (REVIEW_AUDIENCES as readonly unknown[]).includes(schedule.audience) &&
    (REVIEW_MOMENTS as readonly unknown[]).includes(schedule.moment)
  );
}

/**
 * Puts a schedule in one shape: days in order, suppliers without days dropped, and suppliers in a stable order, so two
 * schedules that mean the same are saved the same.
 *
 * @param schedule a valid schedule
 * @returns the same schedule, tidied
 */
export function normalizeSchedule(schedule: OrderReviewSchedule): OrderReviewSchedule {
  const sorted = (days: readonly Weekday[]): Weekday[] => [...days].sort((left, right) => left - right);
  return {
    weekdays: sorted(schedule.weekdays),
    supplierDays: schedule.supplierDays
      .filter((entry) => entry.weekdays.length > 0)
      .map((entry) => ({ supplierId: entry.supplierId, weekdays: sorted(entry.weekdays) }))
      .sort((left, right) => left.supplierId.localeCompare(right.supplierId)),
    audience: schedule.audience,
    moment: schedule.moment,
  };
}

/**
 * The day of the week of a calendar day. It works on the date alone, so the time zone of the computer cannot move it.
 *
 * @param day the local day as `YYYY-MM-DD`
 * @returns 0 for Sunday to 6 for Saturday
 * @throws RangeError if the text is not a day
 */
export function weekdayOf(day: string): Weekday {
  const match = DAY_TEXT.exec(day);
  if (match === null) {
    throw new RangeError('Expected a day as YYYY-MM-DD');
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay() as Weekday;
}

/**
 * What a day of the week reviews. A day of every supplier reviews everything, even if some supplier also has it; a day of
 * only some suppliers reviews their products.
 *
 * @param schedule the schedule of the register
 * @param weekday the day of the week
 * @returns the scope of the review, or null when that day is not a review day
 */
export function reviewScopeOn(schedule: OrderReviewSchedule, weekday: Weekday): ReviewScope | null {
  if (schedule.weekdays.includes(weekday)) {
    return { kind: 'all' };
  }
  const supplierIds = schedule.supplierDays.filter((entry) => entry.weekdays.includes(weekday)).map((entry) => entry.supplierId);
  return supplierIds.length === 0 ? null : { kind: 'suppliers', supplierIds };
}

/**
 * Tells whether a person is one the schedule asks.
 *
 * @param audience who the schedule asks
 * @param role the role of the person signed in
 * @returns true for an owner always, and for a cashier when everyone is asked
 */
export function isAskedRole(audience: ReviewAudience, role: UserRole): boolean {
  return role === 'owner' || audience === 'everyone';
}

/** How the order-day review stands today, for the register to decide whether to ask. */
export interface OrderReviewStatus {
  /** Today in the time zone of the business, as `YYYY-MM-DD`. */
  readonly day: string;
  readonly weekday: Weekday;
  readonly schedule: OrderReviewSchedule;
  /** What today reviews, or null when today is not a review day. */
  readonly scope: ReviewScope | null;
  /** True once somebody pressed «Terminar» today: the register does not ask again until the next review day. */
  readonly finished: boolean;
  /** Products of today's review still without an answer. */
  readonly pendingCount: number;
  /** Products of today's review already answered, so a review can resume where it was left. */
  readonly answeredCount: number;
}

/** What the screen knows when it decides whether to ask. */
export interface PromptContext {
  readonly status: OrderReviewStatus;
  readonly role: UserRole;
  /** True once the cash of the day is open. */
  readonly isCashOpen: boolean;
}

/**
 * Decides whether the register should offer the review now. It never opens the review itself: it only says whether the
 * notice that offers it is shown, so a sale in progress is never interrupted.
 *
 * @param context today's status, who is signed in and whether the cash is open
 * @returns true when today is a review day, it is not finished, something is left to answer, the person is asked, and the
 *   chosen moment arrived
 */
export function shouldOfferReview({ status, role, isCashOpen }: PromptContext): boolean {
  return (
    status.scope !== null &&
    !status.finished &&
    status.pendingCount > 0 &&
    isAskedRole(status.schedule.audience, role) &&
    (status.schedule.moment === 'sign_in' || isCashOpen)
  );
}

/** Why a product is in the review. */
export type ReviewReason = 'low' | 'out_of_stock';

/** How the suggested quantity was worked out, so the screen can say it. */
export type SuggestionBasis = 'to_maximum' | 'last_order' | 'to_double_minimum' | 'one_unit';

/** A supplier that can bring a product, with what it asks for it. */
export interface ReviewOffer {
  readonly supplierId: string;
  readonly supplierName: string;
  readonly supplierCode: string | null;
  /** The list cost without VAT, in millionths of a peso, or null. */
  readonly listCostE6: number | null;
  /** The same cost with the VAT of the product, or null. */
  readonly costWithVatE6: number | null;
}

/** What was answered about a product today. */
export interface ReviewAnswer {
  readonly decision: 'order' | 'skip';
  readonly supplierId: string | null;
  readonly quantityMilli: number | null;
  /** The draft the product was put on, for «Sí». */
  readonly orderId: string | null;
  readonly folio: number | null;
}

/** One product to answer. */
export interface ReviewItem {
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly stockMilli: number;
  /** The minimum of F2-12; null for a product without levels that is in only because it ran out. */
  readonly minimumMilli: number | null;
  readonly reorderPointMilli: number | null;
  readonly maximumMilli: number | null;
  readonly reason: ReviewReason;
  readonly suggestedMilli: number;
  readonly suggestionBasis: SuggestionBasis;
  /** The suppliers with codes for the product, the main one first (cheapest list cost); empty when none has it. */
  readonly offers: readonly ReviewOffer[];
  /** The cost of the product with VAT, for a product no supplier has a list cost for, or null. */
  readonly productCostWithVatE6: number | null;
  /** The last time it sold, or null. */
  readonly lastSoldAt: string | null;
  /** What was answered today, or null. */
  readonly answer: ReviewAnswer | null;
}

/** Something customers asked for lately that the store does not carry (E1-49), as a reminder at the end. */
export interface ReviewMissingItem {
  readonly description: string;
  readonly timesAsked: number;
  readonly lastAskedAt: string;
}

/** Everything a review goes through on a day. */
export interface ReviewSheet {
  readonly day: string;
  readonly scope: ReviewScope;
  readonly items: readonly ReviewItem[];
  /** Pending missing items asked for in the last days. */
  readonly missingItems: readonly ReviewMissingItem[];
}

/** What the person answered for one product. */
export interface AnswerReviewRequest {
  /** The day of the review the screen is showing; it is refused once the day changed. */
  readonly day: string;
  readonly productId: string;
  readonly decision: 'order' | 'skip';
  /** The supplier to order from, required for «Sí». */
  readonly supplierId: string | null;
  /** How much to order, in thousandths of the unit, required for «Sí». */
  readonly quantityMilli: number | null;
  readonly ownerPin?: string;
}

/** How an answer ended. */
export type AnswerReviewResult =
  | { readonly status: 'ordered'; readonly answer: ReviewAnswer; readonly supplierName: string }
  | { readonly status: 'skipped'; readonly answer: ReviewAnswer }
  /** The screen was left open past midnight: it should load today's review. */
  | { readonly status: 'day_changed'; readonly day: string }
  | { readonly status: 'product_not_found' }
  | { readonly status: 'supplier_not_found' }
  /** The draft of that supplier has no room for another line. */
  | { readonly status: 'full' }
  /** Another screen changed the draft at the same time; answering again works. */
  | { readonly status: 'stale' }
  | OwnerRefusalResult;

/** A draft the review put products on. */
export interface ReviewDraft {
  readonly orderId: string;
  readonly folio: number;
  readonly supplierName: string;
  /** How many products today's review added to it. */
  readonly addedToday: number;
  readonly lineCount: number;
  readonly totalCents: number;
  /** False when it was already sent or discarded: there is nothing left to send. */
  readonly isDraft: boolean;
}

/** The end of a review: what was ordered and from whom. */
export interface ReviewSummary {
  readonly day: string;
  readonly ordered: number;
  readonly skipped: number;
  readonly unanswered: number;
  readonly drafts: readonly ReviewDraft[];
}

export type FinishReviewResult = { readonly status: 'finished'; readonly summary: ReviewSummary } | { readonly status: 'day_changed'; readonly day: string };

/** What the owner asks for to change the schedule. */
export interface SaveReviewScheduleRequest {
  readonly schedule: OrderReviewSchedule;
  readonly ownerPin?: string;
}

export type SaveReviewScheduleResult = { readonly status: 'saved'; readonly schedule: OrderReviewSchedule } | { readonly status: 'unchanged'; readonly schedule: OrderReviewSchedule } | OwnerRefusalResult;

/** What the screens of the review reach in the main process. */
export interface OrderReviewApi {
  /** How today's review stands. */
  orderReviewStatus(): Promise<OrderReviewStatus>;
  /** The products of today's review with what was answered, or of every low product when today is not a review day. */
  orderReviewSheet(): Promise<ReviewSheet>;
  answerOrderReview(request: AnswerReviewRequest): Promise<AnswerReviewResult>;
  /** Ends today's review and says what was ordered. */
  finishOrderReview(day: string): Promise<FinishReviewResult>;
  saveOrderReviewSchedule(request: SaveReviewScheduleRequest): Promise<SaveReviewScheduleResult>;
}

/** The names of the channels of the review. */
export const ORDER_REVIEW_CHANNELS = {
  status: 'order-review:status',
  sheet: 'order-review:sheet',
  answer: 'order-review:answer',
  finish: 'order-review:finish',
  saveSchedule: 'order-review:save-schedule',
} as const;
