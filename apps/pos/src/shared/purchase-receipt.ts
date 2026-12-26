import type { Unit } from '@pos-saas/money';

import type { OwnerRefusalResult } from './supplier-order';
import type { LotEntry } from './traceability';

/** The longest folio of an invoice or a delivery note that the receipt keeps. */
export const MAX_DOCUMENT_FOLIO_LENGTH = 40;

/** How far an order has been received. */
export type ReceivedState = 'none' | 'partial' | 'complete';

/** A line of a sent order, with what already arrived against it. */
export interface ReceivingLine {
  readonly lineNumber: number;
  readonly productId: string;
  readonly description: string;
  readonly supplierCode: string | null;
  readonly unit: Unit;
  /** What was ordered, in thousandths of the unit. */
  readonly orderedMilli: number;
  /** What the earlier receipts brought, in thousandths of the unit. */
  readonly receivedMilli: number;
  /** What is still missing, never below zero. */
  readonly pendingMilli: number;
  /** The cost the order estimated, in millionths of a peso, when it had one. */
  readonly estimatedCostE6: number | null;
  /** How the product is followed, so the screen asks for its lot or serials (F4-16, F4-17). Absent for a plain product. */
  readonly tracking?: 'lot' | 'serial';
}

/** A receipt already recorded against an order. */
export interface ReceiptSummary {
  readonly id: string;
  readonly folio: number;
  readonly documentFolio: string | null;
  readonly receivedAt: string;
  readonly lineCount: number;
  /** What the goods cost before VAT, in cents. */
  readonly totalCents: number;
}

/** Everything the screen needs to receive goods against a sent order. */
export interface ReceivingSheet {
  readonly orderId: string;
  readonly orderFolio: number;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly lines: readonly ReceivingLine[];
  readonly receipts: readonly ReceiptSummary[];
  readonly state: ReceivedState;
}

/** The answer when the screen asks for the sheet of an order. */
export type ReceivingSheetResult =
  | { readonly status: 'ready'; readonly sheet: ReceivingSheet }
  | { readonly status: 'not_found' }
  /** A draft is not received: it has to be sent first. */
  | { readonly status: 'not_sent' };

/** What arrived of one line of the order. */
export interface ReceiptLineRequest {
  readonly lineNumber: number;
  /** In thousandths of the unit, above zero. A line that did not arrive is left out. */
  readonly quantityMilli: number;
  /** The real cost per unit before VAT, in millionths of a peso. */
  readonly unitCostE6: number;
  /** The lots of a product followed by lot, which add up to the quantity (F4-16, ADR 0147). */
  readonly lots?: readonly LotEntry[];
  /** One serial per piece of a product followed by serial (F4-17). */
  readonly serials?: readonly string[];
}

/** Why the lots or the serials of a line cannot be received. */
export type TraceProblem = 'lots_do_not_add_up' | 'serials_do_not_add_up' | 'duplicate_serial';

/** A receipt to record. */
export interface RecordReceiptRequest {
  readonly orderId: string;
  /** The folio of the invoice or delivery note that came with the goods. */
  readonly documentFolio: string | null;
  /** The subtotal before VAT that the document says, to compare with what was received. */
  readonly documentSubtotalCents: number | null;
  readonly lines: readonly ReceiptLineRequest[];
  readonly ownerPin?: string;
}

/** Something that did not match the order or the document, to show and to write in the audit log. */
export type ReceiptDifference =
  | { readonly kind: 'short'; readonly lineNumber: number; readonly description: string; readonly unit: Unit; readonly missingMilli: number }
  | { readonly kind: 'over'; readonly lineNumber: number; readonly description: string; readonly unit: Unit; readonly extraMilli: number }
  | {
      readonly kind: 'cost';
      readonly lineNumber: number;
      readonly description: string;
      readonly estimatedCostE6: number;
      readonly unitCostE6: number;
      /** The change against the order in hundredths of a percent, signed. */
      readonly changeBasisPoints: number;
    }
  | { readonly kind: 'document'; readonly documentSubtotalCents: number; readonly totalCents: number };

/** The answer to recording a receipt. */
export type RecordReceiptResult =
  | { readonly status: 'recorded'; readonly receipt: ReceiptSummary; readonly differences: readonly ReceiptDifference[]; readonly state: ReceivedState }
  | { readonly status: 'not_found' }
  | { readonly status: 'not_sent' }
  | { readonly status: 'empty' }
  /** The lots or serials of a line do not match what arrived, or a serial is already in the register. Nothing was recorded. */
  | { readonly status: 'trace_problem'; readonly productName: string; readonly problem: TraceProblem }
  | OwnerRefusalResult;

/**
 * Writes the folio of a receipt the way it is printed and read aloud.
 *
 * @param folio the number of the receipt
 * @returns text such as "REC-0003"
 */
export function formatReceiptFolio(folio: number): string {
  return `REC-${String(folio).padStart(4, '0')}`;
}

/**
 * How much a cost moved against the estimate, in hundredths of a percent, rounded half away from zero with whole numbers.
 *
 * @param estimatedCostE6 the cost of the order, above zero
 * @param unitCostE6 the real cost
 * @returns the signed change, such as 500 for 5 % more
 */
export function costChangeBasisPoints(estimatedCostE6: number, unitCostE6: number): number {
  const difference = BigInt(unitCostE6 - estimatedCostE6) * 10_000n;
  const estimate = BigInt(estimatedCostE6);
  const magnitude = ((difference < 0n ? -difference : difference) * 2n + estimate) / (estimate * 2n);
  return Number(difference < 0n ? -magnitude : magnitude);
}

/**
 * The state of an order from what was ordered and what arrived of each line.
 *
 * @param lines each line with what was ordered and what arrived
 * @returns `none` when nothing arrived, `complete` when every line arrived whole, and `partial` otherwise
 */
export function receivedStateOf(lines: readonly { readonly orderedMilli: number; readonly receivedMilli: number }[]): ReceivedState {
  if (lines.every(({ receivedMilli }) => receivedMilli === 0)) {
    return 'none';
  }
  return lines.every(({ orderedMilli, receivedMilli }) => receivedMilli >= orderedMilli) ? 'complete' : 'partial';
}
