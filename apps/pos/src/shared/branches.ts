import type { Unit } from '@pos-saas/money';

import type { OwnerRefusalResult } from './supplier-order';
import type { LotTake } from './traceability';

/** The states of a transfer, computed from whether it was received and whether what arrived matches (ADR 0151). */
export const TRANSFER_STATUSES = ['sent', 'received', 'received_with_differences'] as const;

/** One of the states of a transfer. */
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** The longest note a sender or a receiver may write. */
export const MAX_TRANSFER_NOTE_LENGTH = 200;

/** The most lines one transfer may carry, as the contract allows. */
export const MAX_TRANSFER_LINES = 200;

/** A branch of the business, as the branch feed of the core describes it. */
export interface BranchInfo {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** Whether this register belongs to it. */
  readonly isOwn: boolean;
}

/** One line of a transfer, with what arrived once it was received. */
export interface TransferLineView {
  readonly lineId: string;
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
  /** What arrived, or null while it is on its way. */
  readonly receivedMilli: number | null;
  readonly lots: readonly LotTake[];
  readonly serials: readonly string[];
}

/** A transfer as the register shows it. */
export interface TransferSummary {
  readonly id: string;
  readonly sourceBranch: { readonly id: string; readonly name: string };
  readonly destinationBranch: { readonly id: string; readonly name: string };
  readonly sentAt: string;
  readonly note: string | null;
  readonly status: TransferStatus;
  readonly receivedAt: string | null;
  readonly lines: readonly TransferLineView[];
}

/** What the screen «Traspasos» shows. */
export interface TransfersOverview {
  /** The branch of this register, or null while the core has not said it. Sending needs it. */
  readonly ownBranch: BranchInfo | null;
  /** Every other branch of the business, where goods can go. */
  readonly destinations: readonly BranchInfo[];
  /** Transfers on their way to this branch. */
  readonly incoming: readonly TransferSummary[];
  /** Transfers that left this branch, newest first, at most 50. */
  readonly sent: readonly TransferSummary[];
}

/** One line to send. */
export interface SendTransferLine {
  readonly productId: string;
  readonly quantityMilli: number;
  /** For a product followed by serial: which pieces leave. The first ones in the store when absent. */
  readonly serialNumbers?: readonly string[];
}

/** What the screen sends to dispatch goods to another branch. */
export interface SendTransferRequest {
  readonly destinationBranchId: string;
  readonly note: string | null;
  readonly lines: readonly SendTransferLine[];
  /** The PIN of an owner, when a cashier sends it. */
  readonly ownerPin?: string;
}

/** How a send ended. */
export type SendTransferResult =
  | { readonly status: 'sent'; readonly transfer: TransferSummary }
  /** The core has not told this register its branch yet, so it cannot say where the goods leave from. */
  | { readonly status: 'no_branch' }
  | { readonly status: 'unknown_destination' }
  | { readonly status: 'product_not_found'; readonly productId: string }
  /** A product followed by serial needs whole pieces with a serial each in the store. */
  | { readonly status: 'not_enough_serials'; readonly productName: string }
  | OwnerRefusalResult;

/** What arrived of one line. */
export interface ReceiveTransferLine {
  readonly lineId: string;
  readonly receivedMilli: number;
}

/** What the screen sends when the goods arrive. */
export interface ReceiveTransferRequest {
  readonly transferId: string;
  readonly note: string | null;
  readonly lines: readonly ReceiveTransferLine[];
}

/** How a receipt ended. */
export type ReceiveTransferResult =
  | { readonly status: 'received'; readonly transfer: TransferSummary }
  | { readonly status: 'not_found' }
  | { readonly status: 'already_received' }
  /** The transfer goes to another branch. */
  | { readonly status: 'not_for_this_branch' };

/** The channels of the screen «Traspasos». */
export const TRANSFER_CHANNELS = {
  overview: 'transfers:overview',
  send: 'transfers:send',
  receive: 'transfers:receive',
  incomingCount: 'transfers:incoming-count',
} as const;

/** What the window can ask about transfers (F4-06, ADR 0151). */
export interface TransfersApi {
  overview(): Promise<TransfersOverview>;
  send(request: SendTransferRequest): Promise<SendTransferResult>;
  receive(request: ReceiveTransferRequest): Promise<ReceiveTransferResult>;
  /** How many transfers wait to be received here, for the notices bar. */
  incomingCount(): Promise<number>;
}

/**
 * Computes the state of a transfer from what was sent and what arrived.
 *
 * @param lines each line with what arrived, null while on its way
 * @returns sent, received or received with differences
 */
export function transferStatusOf(lines: readonly { readonly quantityMilli: number; readonly receivedMilli: number | null }[]): TransferStatus {
  if (lines.some((line) => line.receivedMilli === null)) {
    return 'sent';
  }
  return lines.every((line) => line.receivedMilli === line.quantityMilli) ? 'received' : 'received_with_differences';
}
