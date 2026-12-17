/**
 * Corrections to a cash cut (E1-78, ADR 0112). A cut never changes: the owner adds a revision with the new count, and the
 * latest one wins. A `correction` types the right totals; a `redo` voids the count and counts again, bill by bill. What
 * the cut expected never changes, and neither do the sales or the cash movements of its session.
 */

import type { ExpectedCut } from './cash';

/** How far back a cut may be revised: its day and the 7 days before today. */
export const CUT_REVISION_WINDOW_DAYS = 7;

/** The longest reason a revision keeps. */
export const CUT_REVISION_REASON_MAX_LENGTH = 200;

/** A correction of the totals, or a cut voided and counted again. */
export type CutRevisionKind = 'correction' | 'redo';

/** One version of a cut: the original, or one of its revisions, oldest first. */
export interface CutVersion {
  /** The id of the cut for the original, or of the revision. */
  readonly id: string;
  readonly kind: 'original' | CutRevisionKind;
  /** When it was written, in ISO 8601. */
  readonly at: string;
  /** Who wrote it, by name. */
  readonly by: string;
  /** The owner who approved a revision, by name; null for the original. */
  readonly authorizedBy: string | null;
  readonly counted: ExpectedCut;
  /** Why the original did not balance, or why it was revised. */
  readonly reason: string | null;
}

/** A cut with every version of it, as «Cortes anteriores» shows it. */
export interface CutDetail {
  readonly cutId: string;
  /** The day of its cash, `YYYY-MM-DD`. */
  readonly businessDay: string;
  readonly expected: ExpectedCut;
  /** What the latest version counted. */
  readonly counted: ExpectedCut;
  /** Oldest first: the original, then each revision. */
  readonly versions: readonly CutVersion[];
  /** True while the cut is in the window of the last 7 days. */
  readonly canRevise: boolean;
}

/** What the owner asks for. */
export interface ReviseCutRequest {
  readonly cutId: string;
  readonly kind: CutRevisionKind;
  /** A correction types the cash it found. */
  readonly cashCountedCents?: number;
  /** A redo counts the bills and coins again, keyed by their value in cents. */
  readonly counts?: Readonly<Record<number, number>>;
  readonly cardCountedCents: number;
  readonly transferCountedCents: number;
  readonly reason: string;
  /** The PIN of an owner, when a cashier asks (ADR 0047). */
  readonly ownerPin?: string;
}

export type ReviseCutResult =
  | { readonly status: 'revised'; readonly detail: CutDetail }
  | { readonly status: 'not_found' }
  /** The day of the cut is older than the window. */
  | { readonly status: 'too_old' }
  /** A correction that counts exactly what the cut counts now changes nothing, so it is not written. */
  | { readonly status: 'unchanged' }
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string };

/**
 * Tells whether a cut of a day may still be revised.
 *
 * @param cutDay the day of the cut's cash, `YYYY-MM-DD`
 * @param today today in the time zone of the register, `YYYY-MM-DD`
 * @returns true for today and the 7 days before it
 */
export function isWithinRevisionWindow(cutDay: string, today: string): boolean {
  const daysAgo = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${cutDay}T00:00:00Z`)) / 86_400_000;
  return daysAgo >= 0 && daysAgo <= CUT_REVISION_WINDOW_DAYS;
}
