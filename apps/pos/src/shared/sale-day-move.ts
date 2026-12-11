/**
 * Moving a charged sale to another business day (E1-74, ADR 0104): for a sale rung up on the wrong day, such as a sale of
 * today captured while recording yesterday. The sale is never edited; the move is its own record, and the reports read the
 * day of the latest move. The money stays in the cash session that charged it.
 */

/** One day a sale may be moved to. */
export interface MoveTargetDay {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  /** True when the day already has its cash cut: its cut does not change, only «Resumen» and «Ventas del día». */
  readonly isCut: boolean;
}

/** What the screen needs to offer a move. */
export type MoveOptionsResult =
  | {
      readonly status: 'ok';
      readonly saleId: string;
      readonly folio: string;
      readonly totalCents: number;
      /** The business day the sale counts on now. */
      readonly currentDay: string;
      /** True when the day it counts on now already has its cut. */
      readonly currentDayIsCut: boolean;
      /** Today and the past days of the capture window, without the current day, newest first. */
      readonly days: readonly MoveTargetDay[];
    }
  | { readonly status: 'not_found' }
  /** A sale with a return, partial or whole, stays on its day: its refund already counted against it there. */
  | { readonly status: 'has_returns' };

/** What the screen asks for. */
export interface MoveSaleDayRequest {
  readonly saleId: string;
  /** `YYYY-MM-DD`, one of the days the options offered. */
  readonly toDay: string;
  readonly reason: string;
  /** The PIN of an owner, when a cashier asks (ADR 0047). */
  readonly ownerPin?: string;
}

export type MoveSaleDayResult =
  | { readonly status: 'moved'; readonly folio: string; readonly fromDay: string; readonly toDay: string; readonly totalCents: number }
  | { readonly status: 'not_found' }
  | { readonly status: 'has_returns' }
  /** The day is in the future, out of the capture window, or the day the sale already counts on. */
  | { readonly status: 'day_not_allowed' }
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string };

/** The longest reason a move keeps. */
export const MOVE_REASON_MAX_LENGTH = 200;
