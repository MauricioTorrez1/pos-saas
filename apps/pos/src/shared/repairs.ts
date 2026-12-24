/**
 * Repair orders (F2-17, F2-19, ADR 0132): a device a customer leaves at the workshop gets a folio and moves through the
 * states of its repair. The register creates the order offline and sends it to the core with every change of state.
 */

// Only types from the money package: the preload imports this file and can not load another package (ADR 0135).
import type { Unit } from '@pos-saas/money';

import type { OwnerRefused } from './accounts';
import type { PaymentTender } from './payment-plan';

/** Every state of a repair order, in the order a repair usually goes through them. */
export const REPAIR_STATUSES = ['received', 'diagnosing', 'quoted', 'in_repair', 'waiting_part', 'ready', 'delivered', 'returned', 'cancelled'] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

/** The states each one may move to (ADR 0132). The core has the same table in `RepairStatus.java`. */
export const REPAIR_TRANSITIONS: Readonly<Record<RepairStatus, readonly RepairStatus[]>> = {
  received: ['diagnosing', 'returned', 'cancelled'],
  diagnosing: ['quoted', 'returned'],
  quoted: ['in_repair', 'returned'],
  in_repair: ['waiting_part', 'ready'],
  waiting_part: ['in_repair'],
  ready: ['delivered'],
  delivered: [],
  returned: [],
  cancelled: [],
};

export const REPAIR_STATUS_LABELS: Readonly<Record<RepairStatus, string>> = {
  received: 'Recibido',
  diagnosing: 'En diagnóstico',
  quoted: 'Cotizado',
  in_repair: 'En reparación',
  waiting_part: 'Esperando refacción',
  ready: 'Listo',
  delivered: 'Entregado',
  returned: 'Devuelto sin reparar',
  cancelled: 'Cancelado',
};

/** What the button that moves an order to each state says. */
export const REPAIR_ACTION_LABELS: Readonly<Record<RepairStatus, string>> = {
  received: 'Recibir',
  diagnosing: 'Empezar diagnóstico',
  quoted: 'Registrar presupuesto',
  in_repair: 'Aprobado: reparar',
  waiting_part: 'Falta una refacción',
  ready: 'Marcar listo',
  delivered: 'Entregar al cliente',
  returned: 'Devolver sin reparar',
  cancelled: 'Cancelar orden',
};

/** The states where nothing else can happen to an order. */
export const FINAL_REPAIR_STATUSES: readonly RepairStatus[] = ['delivered', 'returned', 'cancelled'];

/** The states where a spare part can be put into the device or back on the shelf (F2-22, ADR 0135). */
export const PART_STATUSES: readonly RepairStatus[] = ['in_repair', 'waiting_part'];

/** The warranty the screen offers on delivery, in days; the person may change it (F2-23, ADR 0135). */
export const DEFAULT_WARRANTY_DAYS = 30;
export const MAX_WARRANTY_DAYS = 365;

export const MAX_REPAIR_CUSTOMER_NAME = 120;
export const MIN_REPAIR_PHONE_DIGITS = 10;
export const MAX_REPAIR_PHONE_DIGITS = 15;
export const MAX_REPAIR_DEVICE = 120;
export const MAX_REPAIR_SERIAL = 60;
export const MAX_REPAIR_ACCESSORIES = 200;
export const MAX_REPAIR_LONG_TEXT = 500;
/** The most orders the list shows; the search narrows them. */
export const MAX_REPAIRS_LISTED = 200;

/**
 * Tells whether an order in one state may move to another.
 *
 * @param from the state it is in
 * @param to the state it would move to
 * @returns true when the transition is in the table
 */
export function canMoveRepair(from: RepairStatus, to: RepairStatus): boolean {
  return REPAIR_TRANSITIONS[from].includes(to);
}

/**
 * Tells whether a text is one of the states.
 *
 * @param value anything
 * @returns true for a known state
 */
export function isRepairStatus(value: unknown): value is RepairStatus {
  return (REPAIR_STATUSES as readonly unknown[]).includes(value);
}

/** The series letter of the repair folios, which keeps them apart from sale and card folios. */
export const REPAIR_FOLIO_SERIES = 'R';
/** Digits of the counter: up to 99,999 repairs per register. */
export const REPAIR_FOLIO_SEQUENCE_DIGITS = 5;
export const MAX_REPAIR_FOLIO_SEQUENCE = 10 ** REPAIR_FOLIO_SEQUENCE_DIGITS - 1;
const REPAIR_FOLIO_PATTERN = /^[A-Z0-9]{4}-R[A-Z0-9]{2}-[0-9]{5}$/u;

/**
 * Writes the folio of a repair order: the prefix of the business, `R`, the register and its counter.
 *
 * @param prefix the four characters of the business, the same of the card folio (ADR 0126)
 * @param registerSegment the two characters of the register
 * @param sequence the counter of repairs of this register, from 1
 * @returns 14 characters, such as `TLAP-RC1-00001`
 * @throws RangeError if a part does not fit the format, or the counter ran out
 */
export function formatRepairFolio(prefix: string, registerSegment: string, sequence: number): string {
  if (!/^[A-Z0-9]{4}$/u.test(prefix) || !/^[A-Z0-9]{2}$/u.test(registerSegment)) {
    throw new RangeError(`Invalid repair folio prefix "${prefix}" or register "${registerSegment}"`);
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > MAX_REPAIR_FOLIO_SEQUENCE) {
    throw new RangeError(`The repair folio counter must be between 1 and ${String(MAX_REPAIR_FOLIO_SEQUENCE)}, got ${String(sequence)}`);
  }
  return `${prefix}-${REPAIR_FOLIO_SERIES}${registerSegment}-${String(sequence).padStart(REPAIR_FOLIO_SEQUENCE_DIGITS, '0')}`;
}

/**
 * Tells whether a text is a repair folio.
 *
 * @param text the text to check
 * @returns true for 14 characters in the format
 */
export function isRepairFolio(text: string): boolean {
  return REPAIR_FOLIO_PATTERN.test(text);
}

/**
 * Keeps only the digits of a phone the person typed: «55 1234-5678» gives «5512345678».
 *
 * @param typed what the person typed
 * @returns the digits, or null when there are fewer than 10 or more than 15
 */
export function normalizeRepairPhone(typed: string): string | null {
  const digits = typed.replace(/\D/gu, '');
  return digits.length >= MIN_REPAIR_PHONE_DIGITS && digits.length <= MAX_REPAIR_PHONE_DIGITS ? digits : null;
}

/** A device the person receives at the counter. */
export interface CreateRepairRequest {
  /** A UUID the screen creates once per new order. Sending it again returns the same order instead of a second one. */
  readonly idempotencyKey: string;
  /** The registered customer, if any (F2-04); its name and phone go in the fields below. */
  readonly customerId: string | null;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly device: string;
  readonly serialNumber: string | null;
  readonly accessories: string | null;
  readonly reportedFault: string;
  /** How the device arrives: scratches, missing screws. */
  readonly condition: string | null;
  /** A first estimate in cents, or null when nobody gave one yet. */
  readonly estimateCents: number | null;
  /** Cash the customer left, in cents; zero for none. */
  readonly depositCents: number;
}

/** One change of state, as the history shows it. */
export interface RepairStatusChange {
  readonly id: string;
  readonly fromStatus: RepairStatus;
  readonly toStatus: RepairStatus;
  readonly estimateCents: number | null;
  readonly note: string | null;
  readonly changedBy: string;
  readonly changedByName: string;
  readonly changedAt: string;
}

/** One spare part put into the device (positive quantity) or back on the shelf (negative), as the order lists it. */
export interface RepairPart {
  readonly id: string;
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  /** In thousandths of the unit: positive when it was used, negative when it went back to the shelf. */
  readonly quantityMilli: number;
  /** The price with VAT the product had then, in ten-thousandths of a peso; only a reference for the charge. */
  readonly unitPriceE4: number;
  readonly usedBy: string;
  readonly usedByName: string;
  readonly usedAt: string;
}

/** What a part adds up to in an order, once the ones put back are taken off. */
export interface RepairPartTotal {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
  readonly unitPriceE4: number;
}

/** The ways the balance of a delivery can be paid (F2-23b, ADR 0138): no credit and no points. */
export const REPAIR_PAYMENT_METHODS = ['cash', 'card_manual', 'transfer'] as const;
export type RepairPaymentMethod = (typeof REPAIR_PAYMENT_METHODS)[number];

/** One way the balance of a delivery was paid. */
export interface RepairPayment {
  readonly id: string;
  readonly method: RepairPaymentMethod;
  readonly amountCents: number;
  /** The folio of the terminal or the reference of the transfer; null in cash. */
  readonly reference: string | null;
  /** The local folio of a card (ADR 0126), from the same counter as the card payments of the sales. */
  readonly localFolio: string | null;
}

/** How a repaired device was handed over: what was charged and until when the repair is guaranteed. */
export interface RepairDelivery {
  readonly id: string;
  /** What the repair costs in all, in cents. */
  readonly totalCents: number;
  /** The deposit received with the device, already in an earlier cut. */
  readonly depositCents: number;
  /** What was charged on delivery: the total less the deposit. */
  readonly balanceCents: number;
  /** Zero for no warranty. */
  readonly warrantyDays: number;
  /** The last day of the warranty, `YYYY-MM-DD`, or null without one. */
  readonly warrantyUntil: string | null;
  readonly deliveredBy: string;
  readonly deliveredByName: string;
  readonly deliveredAt: string;
  /** How the balance was paid, cash first (F2-23b); empty without a balance. */
  readonly payments: readonly RepairPayment[];
}

/** The order a warranty claim is the warranty of (F2-25, ADR 0138). */
export interface RepairWarrantyOf {
  readonly orderId: string;
  readonly folio: string;
  /** The owner who opened the claim after the warranty had run out, or null while it was in force. */
  readonly authorizedByName: string | null;
}

/** A repair order, whole. */
export interface RepairOrder {
  readonly id: string;
  readonly folio: string;
  readonly status: RepairStatus;
  readonly customerId: string | null;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly device: string;
  readonly serialNumber: string | null;
  readonly accessories: string | null;
  readonly reportedFault: string;
  readonly condition: string | null;
  /** The estimate of the reception, replaced by the last quote once there is one. */
  readonly estimateCents: number | null;
  readonly depositCents: number;
  readonly receivedBy: string;
  readonly receivedByName: string;
  readonly receivedAt: string;
  /** Copies of its current receipt: the one of the reception, or the one of the delivery once it was delivered. */
  readonly timesPrinted: number;
  readonly history: readonly RepairStatusChange[];
  /** Every part used or put back, oldest first (F2-22). */
  readonly parts: readonly RepairPart[];
  /** How it was handed over, once it was (F2-23). */
  readonly delivery: RepairDelivery | null;
  /** The order this one is the warranty of, when it is a warranty claim (F2-25); it is delivered without a charge. */
  readonly warrantyOf: RepairWarrantyOf | null;
}

/**
 * Adds up the parts of an order by product, taking off the ones put back. A product whose parts all went back is left out.
 *
 * @param parts the parts of the order, as it lists them
 * @returns one total per product still in the device, in the order each was first used
 */
export function partTotals(parts: readonly RepairPart[]): RepairPartTotal[] {
  const totals = new Map<string, RepairPartTotal>();
  for (const part of parts) {
    const current = totals.get(part.productId);
    totals.set(part.productId, {
      productId: part.productId,
      productName: part.productName,
      unit: part.unit,
      quantityMilli: (current?.quantityMilli ?? 0) + part.quantityMilli,
      unitPriceE4: current?.unitPriceE4 ?? part.unitPriceE4,
    });
  }
  return [...totals.values()].filter((total) => total.quantityMilli > 0);
}

/** Whether the warranty of a delivered order still covers it on a day. */
export type WarrantyState = 'none' | 'active' | 'expired';

/**
 * Tells whether a delivery is still under warranty. The warranty covers its whole last day.
 *
 * @param delivery how the order was handed over, or null when it was not
 * @param today the day to ask about, `YYYY-MM-DD`
 * @returns `none` without warranty, `active` through its last day, or `expired` after it
 */
export function warrantyState(delivery: Pick<RepairDelivery, 'warrantyUntil'> | null, today: string): WarrantyState {
  if (delivery?.warrantyUntil == null) {
    return 'none';
  }
  return today <= delivery.warrantyUntil ? 'active' : 'expired';
}

/** One row of the list. */
export interface RepairSummary {
  readonly id: string;
  readonly folio: string;
  readonly status: RepairStatus;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly device: string;
  readonly receivedAt: string;
}

/** Which orders the list shows: the open ones, or all of them. */
export const REPAIR_FILTERS = ['open', 'all'] as const;
export type RepairFilter = (typeof REPAIR_FILTERS)[number];

/** A search of the list: a folio, its number, a name or a phone, and whether closed orders show too. */
export interface RepairSearch {
  readonly text: string;
  readonly filter: RepairFilter;
}

export type CreateRepairResult =
  | { readonly status: 'created'; readonly order: RepairOrder }
  | { readonly status: 'invalid'; readonly message: string }
  /** There is a deposit and no cash session is open to receive it. */
  | { readonly status: 'cash_closed' };

/** A change of state the person asks for. */
export interface ChangeRepairStatusRequest {
  readonly orderId: string;
  /** The state the screen showed, so a change made meanwhile is not overwritten. */
  readonly fromStatus: RepairStatus;
  readonly toStatus: RepairStatus;
  /** Required to move to `quoted`; ignored otherwise. */
  readonly estimateCents: number | null;
  readonly note: string | null;
  /** The PIN of an owner, when a cashier cancels an order. */
  readonly ownerPin?: string;
}

export type ChangeRepairStatusResult =
  | { readonly status: 'changed'; readonly order: RepairOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'cash_closed' }
  | OwnerRefused;

/** A spare part the person puts into the device, or back on the shelf. */
export interface UseRepairPartRequest {
  readonly orderId: string;
  /** A UUID the screen creates once per part. Sending it again does not take the stock out twice. */
  readonly idempotencyKey: string;
  readonly productId: string;
  /** In thousandths of the unit of the product: positive to use it, negative to put it back. */
  readonly quantityMilli: number;
}

export type UseRepairPartResult =
  | { readonly status: 'recorded'; readonly order: RepairOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid'; readonly message: string };

/** The handing over of a repaired device: what it costs in all and how long it is guaranteed. */
export interface DeliverRepairRequest {
  readonly orderId: string;
  /** What the repair costs in all, in cents; the deposit is taken off it. Zero for a warranty claim. */
  readonly totalCents: number;
  /** From 0 (none) to {@link MAX_WARRANTY_DAYS}. */
  readonly warrantyDays: number;
  readonly note: string | null;
  /**
   * How the balance is paid, as the payment form of the sale gives it: cash, cards with the folio of the terminal and
   * transfers with their reference (F2-23b). Without it, the whole balance is paid in cash.
   */
  readonly payment?: PaymentTender;
}

export type DeliverRepairResult =
  | {
      readonly status: 'delivered';
      readonly order: RepairOrder;
      /** The cash to give back. */
      readonly changeCents: number;
      /** The local folio of each card payment, to write on the voucher. */
      readonly cardFolios: readonly string[];
    }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid'; readonly message: string }
  /** There is a balance to charge and no cash session is open to receive it. */
  | { readonly status: 'cash_closed' };

/** A customer brings back a delivered device under its warranty (F2-25, ADR 0138). */
export interface ClaimWarrantyRequest {
  /** A UUID the screen creates once per claim. Sending it again returns the same order instead of a second one. */
  readonly idempotencyKey: string;
  /** The delivered order the claim is the warranty of. */
  readonly originalOrderId: string;
  readonly reportedFault: string;
  readonly condition: string | null;
  /** True to open it although the warranty ran out; an owner approves it. */
  readonly override: boolean;
  /** The PIN of an owner, when a cashier opens an expired warranty. */
  readonly ownerPin?: string;
}

export type ClaimWarrantyResult =
  | { readonly status: 'created'; readonly order: RepairOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid'; readonly message: string }
  /** The warranty ran out on `warrantyUntil`, or there was none (null); an owner may open it anyway. */
  | { readonly status: 'expired'; readonly warrantyUntil: string | null }
  | OwnerRefused;

export type PrintRepairResult = { readonly status: 'printed' } | { readonly status: 'no_printer' } | { readonly status: 'failed'; readonly message: string };

/** The channels between the screen and the main process. */
export const REPAIR_CHANNELS = {
  list: 'repairs:list',
  get: 'repairs:get',
  create: 'repairs:create',
  changeStatus: 'repairs:change-status',
  preview: 'repairs:preview',
  print: 'repairs:print',
  usePart: 'repairs:use-part',
  deliver: 'repairs:deliver',
  claimWarranty: 'repairs:claim-warranty',
  peekCardFolio: 'repairs:peek-card-folio',
} as const;

/** The bridge of the repairs. Anyone signed in receives and moves orders; cancelling one needs an owner. */
export interface RepairsApi {
  list(search: RepairSearch): Promise<RepairSummary[]>;
  get(orderId: string): Promise<RepairOrder | null>;
  create(request: CreateRepairRequest): Promise<CreateRepairResult>;
  changeStatus(request: ChangeRepairStatusRequest): Promise<ChangeRepairStatusResult>;
  /** @returns the lines of the receipt, as the ticket printer would print them */
  preview(orderId: string): Promise<string[]>;
  print(orderId: string): Promise<PrintRepairResult>;
  /** Puts a spare part into the device or back on the shelf, and moves the stock with it (F2-22). */
  usePart(request: UseRepairPartRequest): Promise<UseRepairPartResult>;
  /** Hands a ready device over: charges the balance in cash, by card or by transfer and records the warranty (F2-23, F2-23b). */
  deliver(request: DeliverRepairRequest): Promise<DeliverRepairResult>;
  /** Opens a new order under the warranty of a delivered one (F2-25). */
  claimWarranty(request: ClaimWarrantyRequest): Promise<ClaimWarrantyResult>;
  /** @returns the local folio the next card payment gets, to type it in the terminal before charging */
  peekCardFolio(): Promise<string>;
}
