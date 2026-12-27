import type { Unit } from '@pos-saas/money';

import type { PrescriptionRule } from './prescription';
import type { OwnerRefusalResult } from './supplier-order';

/**
 * How a product's stock is followed (F4-16, F4-17, ADR 0148): as a quantity like every product of the hardware store, by lot
 * and expiry, or one piece at a time by serial number.
 */
export const STOCK_TRACKINGS = ['none', 'lot', 'serial'] as const;

/** One of the ways of following the stock. */
export type StockTracking = (typeof STOCK_TRACKINGS)[number];

/** The longest lot code a label carries. */
export const MAX_LOT_CODE_LENGTH = 40;

/** The longest serial number a label carries. */
export const MAX_SERIAL_LENGTH = 60;

/** The most serials or lots one entry takes, so a broken screen cannot hold the main process. */
export const MAX_TRACE_ENTRIES = 500;

/** A lot is about to expire when its date is this many days away or fewer (F4-16). */
export const NEAR_EXPIRY_DAYS = 30;

/** The age a buyer of a restricted product must have, as the confirmation says it (F4-20). */
export const MINIMUM_BUYER_AGE = 18;

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u;

/**
 * Writes a serial number the one way the register keeps it, so «ab-12 » and «AB-12» are the same piece.
 *
 * @param text what was scanned or typed
 * @returns the serial without spaces around it and in capitals
 */
export function normalizeSerial(text: string): string {
  return text.trim().toUpperCase();
}

/**
 * Writes a lot code the one way the register keeps it.
 *
 * @param text what was scanned or typed
 * @returns the code without spaces around it and in capitals
 */
export function normalizeLotCode(text: string): string {
  return text.trim().toUpperCase();
}

/**
 * Whether a text is a calendar day as the register writes them.
 *
 * @param text such as `2027-03-31`
 * @returns true for a real day
 */
export function isCalendarDay(text: string): boolean {
  if (!DAY.test(text)) {
    return false;
  }
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** A lot with what is left of it. */
export interface LotBalance {
  readonly lotId: string;
  readonly code: string;
  /** The day it expires, or null when its label has none. */
  readonly expiresOn: string | null;
  /** What is left, in thousandths of the unit of the product. It is never below zero in a list. */
  readonly quantityMilli: number;
}

/** A lot that arrives or is registered: its code, its expiry and how much of it. */
export interface LotEntry {
  readonly code: string;
  readonly expiresOn: string | null;
  /** In thousandths of the unit, above zero. */
  readonly quantityMilli: number;
}

/** How much of a line comes out of one lot. */
export interface LotTake {
  readonly lotId: string;
  readonly code: string;
  readonly expiresOn: string | null;
  readonly quantityMilli: number;
}

/**
 * Whether a lot has expired on a day: it is good through the day its label says.
 *
 * @param expiresOn the day it expires, or null
 * @param today the local day
 * @returns true when that day has passed
 */
export function isExpired(expiresOn: string | null, today: string): boolean {
  return expiresOn !== null && expiresOn < today;
}

/**
 * The days left before a lot expires.
 *
 * @param expiresOn the day it expires
 * @param today the local day
 * @returns 0 on its last day, negative once it expired
 */
export function daysUntil(expiresOn: string, today: string): number {
  return Math.round((Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/**
 * The lots a quantity comes out of, first expired first out (FEFO, F4-16): the lot the cashier chose goes first, then the
 * lots that are still good, the earliest expiry first and those without a date last. A lot that already expired is only
 * taken when the cashier chose it, because it should be written off rather than sold. What no lot covers is left out: the
 * sale never waits for a lot, because the register must always be able to sell (ADR 0148).
 *
 * @param lots the lots of the product with what is left of each
 * @param quantityMilli what the line takes, in thousandths of the unit
 * @param today the local day, to tell an expired lot
 * @param chosenLotId the lot the cashier chose, if any
 * @returns what comes out of each lot, in the order it is taken
 */
export function allocateFefo(lots: readonly LotBalance[], quantityMilli: number, today: string, chosenLotId?: string | null): LotTake[] {
  const chosen = lots.find((lot) => lot.lotId === chosenLotId);
  const good = sortByExpiry(lots.filter((lot) => lot !== chosen && !isExpired(lot.expiresOn, today)));
  const takes: LotTake[] = [];
  let remaining = quantityMilli;
  for (const lot of chosen === undefined ? good : [chosen, ...good]) {
    if (remaining <= 0) {
      break;
    }
    const take = Math.min(remaining, lot.quantityMilli);
    if (take > 0) {
      takes.push({ lotId: lot.lotId, code: lot.code, expiresOn: lot.expiresOn, quantityMilli: take });
      remaining -= take;
    }
  }
  return takes;
}

/**
 * Orders lots as FEFO takes them: the earliest expiry first, those without a date last, then by code.
 *
 * @param lots the lots
 * @returns a new list in that order
 */
export function sortByExpiry<T extends Pick<LotBalance, 'code' | 'expiresOn'>>(lots: readonly T[]): T[] {
  return [...lots].sort((left, right) => {
    if (left.expiresOn !== right.expiresOn) {
      if (left.expiresOn === null) {
        return 1;
      }
      if (right.expiresOn === null) {
        return -1;
      }
      return left.expiresOn < right.expiresOn ? -1 : 1;
    }
    return left.code.localeCompare(right.code);
  });
}

/** How a product is followed and what of its stock is in lots or serials (ADR 0148). */
export interface ProductControls {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly tracking: StockTracking;
  readonly ageRestricted: boolean;
  /** Whether a sale asks for the medical prescription, and keeps it (F4-21, ADR 0158). */
  readonly prescription: PrescriptionRule;
  /** The stock of the product as the ledger says, in thousandths. */
  readonly stockMilli: number;
  /** Its lots with something left, FEFO order. Empty unless it is followed by lot. */
  readonly lots: readonly LotBalance[];
  /** The serials in the store, in order. Empty unless it is followed by serial. */
  readonly serialsInStock: readonly string[];
  /** The stock that is not in any lot or serial yet, in thousandths, never below zero. */
  readonly untrackedMilli: number;
}

/** What the owner sets in the panel of a product. */
export interface SetProductControlsRequest {
  readonly productId: string;
  readonly tracking: StockTracking;
  readonly ageRestricted: boolean;
  /** Whether a sale asks for the medical prescription (F4-21). Absent keeps the rule the product has. */
  readonly prescription?: PrescriptionRule;
  readonly ownerPin?: string;
}

/** How setting the controls ended. */
export type SetProductControlsResult =
  | { readonly status: 'saved'; readonly controls: ProductControls }
  | { readonly status: 'product_not_found' }
  /** Only a product sold by the piece has one serial per unit. */
  | { readonly status: 'serial_needs_pieces' }
  | OwnerRefusalResult;

/** The stock already on the shelf that the owner puts into lots or serials when the product starts being followed. */
export interface RegisterControlledStockRequest {
  readonly productId: string;
  readonly lots?: readonly LotEntry[];
  readonly serials?: readonly string[];
  readonly ownerPin?: string;
}

/** How registering the stock ended. */
export type RegisterControlledStockResult =
  | { readonly status: 'saved'; readonly controls: ProductControls }
  | { readonly status: 'product_not_found' }
  /** The product is not followed by lot or serial, or the entries are of the other kind. */
  | { readonly status: 'not_controlled' }
  /** More than the stock that is not in a lot or serial yet. */
  | { readonly status: 'exceeds_stock'; readonly untrackedMilli: number }
  | { readonly status: 'duplicate_serial'; readonly serialNumber: string }
  | OwnerRefusalResult;

/** A lot whose expiry is near or past, with what is left of it (F4-16). */
export interface ExpiryAlert {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly lotId: string;
  readonly code: string;
  readonly expiresOn: string;
  readonly quantityMilli: number;
  /** Negative once it expired. */
  readonly daysLeft: number;
}

/** Writing off what is left of a lot, such as when it expired. */
export interface WriteOffLotRequest {
  readonly lotId: string;
  /** In thousandths, above zero and at most what is left. */
  readonly quantityMilli: number;
  readonly reason: string;
  readonly ownerPin?: string;
}

/** How a write-off ended. */
export type WriteOffLotResult =
  | { readonly status: 'saved' }
  | { readonly status: 'lot_not_found' }
  | { readonly status: 'exceeds_lot'; readonly quantityMilli: number }
  | OwnerRefusalResult;

/** Whether a serial can be sold with a product. */
export type SerialCheck =
  /** It is in the store, with this product. */
  | { readonly status: 'available' }
  /** The register has never seen it: it can be sold, and is written down with the sale. */
  | { readonly status: 'new' }
  /** It was sold and not returned. */
  | { readonly status: 'sold' }
  /** It belongs to another product. */
  | { readonly status: 'other_product'; readonly productName: string };

/** One step in the life of a serial. */
export interface SerialEvent {
  readonly kind: 'receipt' | 'registration' | 'sale' | 'return' | 'transfer_out' | 'transfer_in';
  readonly occurredAt: string;
  /** The folio of the sale, for a sale or a return. */
  readonly saleFolio: number | null;
  /** The sale, for a sale or a return, to open its ticket. */
  readonly saleId: string | null;
}

/** Where a serial came from and where it went, for a warranty or a repair (F4-17). */
export interface SerialTrace {
  readonly serialNumber: string;
  readonly productId: string;
  readonly productName: string;
  readonly inStock: boolean;
  /** Oldest first. */
  readonly events: readonly SerialEvent[];
}

/** The bridge of the controlled products. */
export interface TraceabilityApi {
  controlsOf(productId: string): Promise<ProductControls | null>;
  setControls(request: SetProductControlsRequest): Promise<SetProductControlsResult>;
  registerStock(request: RegisterControlledStockRequest): Promise<RegisterControlledStockResult>;
  lotsOf(productId: string): Promise<readonly LotBalance[]>;
  checkSerial(productId: string, serialNumber: string): Promise<SerialCheck>;
  expiryAlerts(): Promise<readonly ExpiryAlert[]>;
  writeOffLot(request: WriteOffLotRequest): Promise<WriteOffLotResult>;
  traceSerial(serialNumber: string): Promise<SerialTrace | null>;
}

/** The channels of the bridge. */
export const TRACEABILITY_CHANNELS = {
  controlsOf: 'traceability:controls-of',
  setControls: 'traceability:set-controls',
  registerStock: 'traceability:register-stock',
  lotsOf: 'traceability:lots-of',
  checkSerial: 'traceability:check-serial',
  expiryAlerts: 'traceability:expiry-alerts',
  writeOffLot: 'traceability:write-off-lot',
  traceSerial: 'traceability:trace-serial',
} as const;
