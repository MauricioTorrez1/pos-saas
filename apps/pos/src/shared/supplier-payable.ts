import type { OwnerRefusalResult } from './supplier-order';

/** The most a single payment to a supplier can be, a million pesos, so a slip of the keyboard is caught. */
export const MAX_SUPPLIER_PAYMENT_CENTS = 100_000_000;

/** The longest reference of a transfer that a payment keeps. */
export const MAX_PAYMENT_REFERENCE_LENGTH = 60;

/** How a supplier is paid: cash leaves the drawer and counts in the cut; a transfer does not touch the drawer. */
export type SupplierPaymentMethod = 'cash' | 'transfer';

/** The buckets of the aging of what is owed, by the days a balance is past its due day. */
export type AgingBucket = 'current' | 'days_1_30' | 'days_31_60' | 'days_61_90' | 'over_90';

/** Every bucket in the order the report shows them. */
export const AGING_BUCKETS: readonly AgingBucket[] = ['current', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90'];

/** What is owed for one receipt: the goods with VAT, due some days after they arrived. */
export interface Payable {
  readonly receiptId: string;
  readonly receiptFolio: number;
  readonly orderFolio: number;
  readonly documentFolio: string | null;
  readonly supplierId: string;
  readonly supplierName: string;
  /** The local day the goods arrived, YYYY-MM-DD. */
  readonly receivedDay: string;
  /** The local day it has to be paid, YYYY-MM-DD: the day it arrived plus the days of credit of the supplier then. */
  readonly dueDay: string;
  /** What the goods cost with VAT, in cents. */
  readonly amountCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  /** Days past the due day, zero or below when it is not due yet. */
  readonly daysOverdue: number;
  readonly bucket: AgingBucket;
}

/** What a supplier is owed, by bucket. */
export interface SupplierAging {
  readonly supplierId: string;
  readonly supplierName: string;
  readonly buckets: Readonly<Record<AgingBucket, number>>;
  readonly balanceCents: number;
}

/** The aging of every supplier with a balance, and the totals of the business. */
export interface PayablesReport {
  /** The local day the report counts from, YYYY-MM-DD. */
  readonly asOfDay: string;
  readonly suppliers: readonly SupplierAging[];
  readonly totals: Readonly<Record<AgingBucket, number>>;
  readonly balanceCents: number;
}

/** One row of the statement of a supplier: a receipt raises the balance and a payment lowers it. */
export interface StatementRow {
  readonly kind: 'receipt' | 'payment';
  /** When it happened, in ISO 8601. */
  readonly occurredAt: string;
  /** Such as "REC-0003 · PED-0007 · FAC-1234" or "Pago en efectivo de REC-0003". */
  readonly description: string;
  readonly chargeCents: number;
  readonly paymentCents: number;
  readonly balanceCents: number;
}

/** The account of one supplier: what is still owed receipt by receipt, and the history with its running balance. */
export interface SupplierStatement {
  readonly supplierId: string;
  readonly supplierName: string;
  readonly paymentTermsDays: number;
  readonly openPayables: readonly Payable[];
  readonly rows: readonly StatementRow[];
  readonly balanceCents: number;
}

/** A payment to record against one receipt. */
export interface PaySupplierRequest {
  readonly receiptId: string;
  /** In cents, above zero and not above the balance. */
  readonly amountCents: number;
  readonly method: SupplierPaymentMethod;
  /** The reference of a transfer, or a note of a cash payment. */
  readonly reference: string | null;
  readonly ownerPin?: string;
}

/** The answer to a payment. */
export type PaySupplierResult =
  | { readonly status: 'paid'; readonly payable: Payable }
  | { readonly status: 'not_found' }
  /** More than what is owed: the owner pays the balance and no more. */
  | { readonly status: 'over_balance'; readonly balanceCents: number }
  /** Paying cash needs the drawer open, because the cash leaves it. */
  | { readonly status: 'no_session' }
  | OwnerRefusalResult;

/**
 * The bucket of a balance by the days it is past due.
 *
 * @param daysOverdue days after the due day, zero or below when not due yet
 * @returns the bucket of the aging
 */
export function agingBucketOf(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) {
    return 'current';
  }
  if (daysOverdue <= 30) {
    return 'days_1_30';
  }
  if (daysOverdue <= 60) {
    return 'days_31_60';
  }
  return daysOverdue <= 90 ? 'days_61_90' : 'over_90';
}

/**
 * Buckets with nothing in them, to add to.
 *
 * @returns zero in every bucket
 */
export function emptyBuckets(): Record<AgingBucket, number> {
  return { current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
}
