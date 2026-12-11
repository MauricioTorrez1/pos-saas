/**
 * The tradesmen club at the register (F2-06, RF-056, ADR 0101): price lists, members and the points ledger. This file
 * holds the types that cross the bridge and the arithmetic that the screen, the main process and the tests share. Money
 * is in integer cents, prices in ten-thousandths of a peso (ADR 0011), and points are whole numbers.
 */

import type { TaxRate } from '@pos-saas/money';

import type { OwnerRefusalResult as OwnerRefusal } from './supplier-order';
import { costWithTaxE6, marginBasisPoints } from './pricing';

/** The most characters of the name of a price list. */
export const MAX_PRICE_LIST_NAME_LENGTH = 40;
/** The most characters of the trade of a member, such as «Plomero». */
export const MAX_TRADE_LENGTH = 40;
/** A list never takes more than this off the public price: 90 %. */
export const MAX_LIST_DISCOUNT_BP = 9_000;
/** The trades the screen suggests; the cashier may type another. */
export const SUGGESTED_TRADES = ['Plomero', 'Electricista', 'Albañil', 'Carpintero', 'Herrero', 'Pintor', 'Jardinero'] as const;

/** What the owner decides about points. */
export interface ClubSettings {
  /** Whether sales of members earn points and points can be redeemed. Off until the owner turns it on. */
  readonly pointsEnabled: boolean;
  /** How much has to be paid for one point, in cents: 10,000 is one point per $100. */
  readonly centsPerPoint: number;
  /** What one point is worth when it is redeemed, in cents: 100 is $1. */
  readonly pointValueCents: number;
  /** Months until an earned point expires; 0 means points never expire. */
  readonly expiryMonths: number;
  /**
   * A line whose margin is below this share of its price before VAT earns no points, in basis points: 500 is 5 %. It keeps
   * the club from paying points on goods already sold at cost. 0 makes every line earn.
   */
  readonly marginFloorBp: number;
}

/** What a new register starts with: points off, one point per $100 worth $1, no expiry, lines under 5 % earn nothing. */
export const DEFAULT_CLUB_SETTINGS: ClubSettings = {
  pointsEnabled: false,
  centsPerPoint: 10_000,
  pointValueCents: 100,
  expiryMonths: 0,
  marginFloorBp: 500,
};

/** A price list: a share off the public price, and a special price for some products. */
export interface PriceList {
  readonly id: string;
  readonly name: string;
  /** What the list takes off the public price, in basis points: 1,000 is 10 %. */
  readonly discountBp: number;
  readonly isActive: boolean;
  /** Products with their own price in this list, with VAT, in ten-thousandths. */
  readonly specialPrices: readonly PriceListItem[];
}

/** A product with its own price in a list. */
export interface PriceListItem {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceE4: number;
}

/** A customer enrolled in the club. */
export interface ClubMember {
  readonly customerId: string;
  readonly customerName: string;
  /** The trade, such as «Plomero»; optional. */
  readonly trade: string | null;
  /** The list the customer buys with, or null for the public price. */
  readonly priceListId: string | null;
  readonly priceListName: string | null;
  readonly isActive: boolean;
  readonly joinedAt: string;
}

/** The kinds of movement of the points ledger. Earn and restore add points; the rest take them away. */
export const LOYALTY_ENTRY_KINDS = ['earn', 'reverse', 'redeem', 'restore', 'expire'] as const;

/** One of the kinds of movement of the points ledger. */
export type LoyaltyEntryKind = (typeof LOYALTY_ENTRY_KINDS)[number];

/** One movement of the points of a customer. The ledger never changes; the balance is the sum of the points. */
export interface LoyaltyEntry {
  readonly id: string;
  readonly kind: LoyaltyEntryKind;
  /** Positive for earn and restore, negative for the rest. */
  readonly points: number;
  readonly occurredAt: string;
  /** When the points of an earn or restore expire, or null if they never do. */
  readonly expiresAt: string | null;
  /** The earn or restore an expire takes points from. */
  readonly lotId: string | null;
  /** The folio of the sale, when this register has it. */
  readonly saleFolio: number | null;
}

/** The points of one customer, as the customer screen shows them. */
export interface LoyaltySummary {
  readonly customerId: string;
  readonly member: ClubMember | null;
  readonly balancePoints: number;
  /** What the balance is worth today, in cents. */
  readonly balanceValueCents: number;
  /** Newest first. */
  readonly entries: readonly (LoyaltyEntry & { readonly balancePoints: number })[];
}

/** What a sale can be paid with in points, which the checkout asks before showing the field. */
export interface RedeemOptions {
  readonly balancePoints: number;
  readonly pointValueCents: number;
  /** The most this sale can take in points, in cents; a multiple of the value of a point. */
  readonly maxCents: number;
}

/** The club report of the owner. */
export interface ClubReport {
  readonly memberCount: number;
  /** Points not yet redeemed nor expired, of every customer. */
  readonly outstandingPoints: number;
  /** What those points are worth today: what the business owes in points, in cents. */
  readonly liabilityCents: number;
  /** Every member, with the sales they made and their points; the most sold first. */
  readonly members: readonly ClubReportRow[];
}

/** One member in the club report. */
export interface ClubReportRow {
  readonly customerId: string;
  readonly name: string;
  readonly trade: string | null;
  readonly priceListName: string | null;
  readonly saleCount: number;
  readonly salesCents: number;
  readonly balancePoints: number;
}

/** Why a sale cannot be paid with points. */
export type PointsRefusal = {
  readonly status: 'points_refused';
  readonly reason: 'no_customer' | 'disabled' | 'not_whole_points' | 'over_balance' | 'below_cost';
  readonly balancePoints: number;
  readonly maxCents: number;
};

/** What the owner sends to change the settings. */
export interface SaveClubSettingsRequest {
  readonly settings: ClubSettings;
  readonly ownerPin?: string;
}

/** What the owner sends to add or change a list. */
export interface SavePriceListRequest {
  /** Absent to add one. */
  readonly priceListId?: string;
  readonly name: string;
  readonly discountBp: number;
  readonly isActive: boolean;
  readonly specialPrices: readonly { readonly productId: string; readonly unitPriceE4: number }[];
  readonly ownerPin?: string;
}

/** What the owner sends to enroll a customer, change the list of a member, or take a member out. */
export interface SaveMemberRequest {
  readonly customerId: string;
  readonly trade: string | null;
  readonly priceListId: string | null;
  readonly isActive: boolean;
  readonly ownerPin?: string;
}

/** What a change of the club answered. */
export type ClubChangeResult<T> =
  | { readonly status: 'saved'; readonly value: T }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'not_found' }
  | OwnerRefusal;

/** The prices a customer pays for some products, which the sale screen asks for when a member is attached. */
export interface CustomerPrices {
  readonly priceListName: string;
  /** The price of each product asked for, with VAT, in ten-thousandths; a product at its public price is left out. */
  readonly prices: Readonly<Record<string, number>>;
}

/** The API the screen calls, exposed by the preload script. */
export interface ClubApi {
  settings(): Promise<ClubSettings>;
  saveSettings(request: SaveClubSettingsRequest): Promise<ClubChangeResult<ClubSettings>>;
  priceLists(): Promise<PriceList[]>;
  savePriceList(request: SavePriceListRequest): Promise<ClubChangeResult<PriceList>>;
  members(): Promise<ClubMember[]>;
  saveMember(request: SaveMemberRequest): Promise<ClubChangeResult<ClubMember>>;
  summary(customerId: string): Promise<LoyaltySummary>;
  pricesFor(customerId: string, productIds: readonly string[]): Promise<CustomerPrices | null>;
  redeemOptions(saleId: string): Promise<RedeemOptions | null>;
  report(): Promise<ClubReport>;
}

/** The channels of the bridge of the club. */
export const CLUB_CHANNELS = {
  settings: 'club:settings',
  saveSettings: 'club:save-settings',
  priceLists: 'club:price-lists',
  savePriceList: 'club:save-price-list',
  members: 'club:members',
  saveMember: 'club:save-member',
  summary: 'club:summary',
  pricesFor: 'club:prices-for',
  redeemOptions: 'club:redeem-options',
  report: 'club:report',
} as const;

const E4_PER_CENT = 100;
const BP = 10_000n;

/**
 * Checks the settings the owner typed.
 *
 * @param settings what the screen sent
 * @returns the sentence to show, or null when they are fine
 */
export function settingsProblem(settings: ClubSettings): string | null {
  if (!Number.isSafeInteger(settings.centsPerPoint) || settings.centsPerPoint < 100 || settings.centsPerPoint > 10_000_000) {
    return 'Un punto debe costar entre $1 y $100,000 de compra.';
  }
  if (!Number.isSafeInteger(settings.pointValueCents) || settings.pointValueCents < 1 || settings.pointValueCents > 100_000) {
    return 'Un punto debe valer entre $0.01 y $1,000.';
  }
  if (settings.pointValueCents > settings.centsPerPoint) {
    return 'Un punto no puede valer más de lo que cuesta ganarlo.';
  }
  if (!Number.isSafeInteger(settings.expiryMonths) || settings.expiryMonths < 0 || settings.expiryMonths > 60) {
    return 'Los puntos vencen entre 0 (nunca) y 60 meses.';
  }
  if (!Number.isSafeInteger(settings.marginFloorBp) || settings.marginFloorBp < 0 || settings.marginFloorBp > 9_000) {
    return 'El margen mínimo va de 0 % a 90 %.';
  }
  return null;
}

/**
 * The lowest price a product can be sold at without losing money: its cost with VAT, rounded up to the cent.
 *
 * @param unitCostE6 the cost per unit without VAT, in millionths of a peso, or null when it is not known
 * @param taxRate the VAT of the product
 * @returns the floor with VAT, in ten-thousandths, or null when the cost is not known
 */
export function costFloorPriceE4(unitCostE6: number | null, taxRate: TaxRate): number | null {
  if (unitCostE6 === null) {
    return null;
  }
  const withTaxE6 = costWithTaxE6(unitCostE6, taxRate);
  return Math.ceil(withTaxE6 / 10_000) * E4_PER_CENT;
}

/** What a list price is worked out from. */
export interface ListPriceInput {
  /** The public price with VAT, in ten-thousandths. */
  readonly publicPriceE4: number;
  /** What the list takes off, in basis points. */
  readonly discountBp: number;
  /** The special price of the product in the list, if it has one. */
  readonly specialPriceE4: number | null;
  /** The cost with VAT, from {@link costFloorPriceE4}, or null when it is not known. */
  readonly floorPriceE4: number | null;
}

/**
 * Works out the price of a product in a list (ADR 0101). A special price wins; otherwise the share comes off the public
 * price and the result is rounded to whole cents, half up. The price never goes below the cost, so a list never sells at a
 * loss, and never above the public price, so a member never pays more than anyone else.
 *
 * @param input the public price, the share, the special price and the floor
 * @returns the price with VAT, in ten-thousandths
 */
export function listUnitPriceE4(input: ListPriceInput): number {
  const { publicPriceE4, discountBp, specialPriceE4, floorPriceE4 } = input;
  const discounted =
    specialPriceE4 ??
    Number(((BigInt(publicPriceE4) * (BP - BigInt(discountBp)) * 2n) / BP + BigInt(E4_PER_CENT)) / (2n * BigInt(E4_PER_CENT))) * E4_PER_CENT;
  const floored = floorPriceE4 === null ? discounted : Math.max(discounted, floorPriceE4);
  return Math.max(1, Math.min(publicPriceE4, floored));
}

/** One line of a sale, as the points rules see it. */
export interface EarningLine {
  readonly lineTotalCents: number;
  readonly unitPriceE4: number;
  readonly taxRate: TaxRate;
  /** The cost without VAT, in millionths, or null when it is not known. */
  readonly unitCostE6: number | null;
  /** A miscellaneous item: its price was typed by hand, so it earns nothing. */
  readonly isMiscellaneous: boolean;
}

/**
 * Says whether a line earns points: a miscellaneous item never does; a product with a known cost does only if its margin
 * reaches the floor; a product without a known cost does, because the register cannot tell.
 *
 * @param line the line
 * @param marginFloorBp the floor of the owner, in basis points
 * @returns true when the line earns
 */
export function lineEarns(line: EarningLine, marginFloorBp: number): boolean {
  if (line.isMiscellaneous) {
    return false;
  }
  if (line.unitCostE6 === null || marginFloorBp === 0) {
    return true;
  }
  const margin = marginBasisPoints(line.unitPriceE4, line.taxRate, line.unitCostE6);
  return margin !== null && margin >= marginFloorBp;
}

/**
 * The part of the eligible amount that was paid with money now: what went on credit earns when it is paid, and what was
 * paid with points earns nothing (ADR 0101).
 *
 * @param eligibleCents the total of the lines that earn
 * @param totalCents the total of the sale
 * @param paidNowCents the total less the parts on credit and in points
 * @returns the cents that earn, rounded down
 */
export function earningCents(eligibleCents: number, totalCents: number, paidNowCents: number): number {
  if (totalCents <= 0 || eligibleCents <= 0 || paidNowCents <= 0) {
    return 0;
  }
  return Number((BigInt(eligibleCents) * BigInt(Math.min(paidNowCents, totalCents))) / BigInt(totalCents));
}

/**
 * Turns money into points, rounded down: $199 at one point per $100 is one point.
 *
 * @param cents what earns
 * @param centsPerPoint the rule of the owner
 * @returns the points
 */
export function pointsFor(cents: number, centsPerPoint: number): number {
  return cents <= 0 ? 0 : Math.floor(cents / centsPerPoint);
}

/** What a sale earned, so a return can take back the right points. */
export interface SaleEarning {
  /** The total of the lines that earned when the sale was made. */
  readonly eligibleCents: number;
  readonly totalCents: number;
  /** The total less the parts on credit and in points. */
  readonly paidNowCents: number;
  /** The rule when the sale was made. */
  readonly centsPerPoint: number;
  /** The points the sale has now: what it earned less what returns already took back. */
  readonly netPoints: number;
}

/**
 * Works out the points a return takes back (ADR 0101): the sale keeps the points of what it still has, worked out again with
 * the rule it was made with, and the rest goes. Returning a line that earned nothing takes nothing back.
 *
 * @param earning what the sale earned and has now
 * @param eligibleRefundedCents what all the returns of the sale gave back for lines that earned, this one included
 * @returns the points to take back; 0 or more
 */
export function pointsToReverse(earning: SaleEarning, eligibleRefundedCents: number): number {
  const remainingEligible = Math.max(earning.eligibleCents - eligibleRefundedCents, 0);
  const keeps = pointsFor(earningCents(remainingEligible, earning.totalCents, earning.paidNowCents), earning.centsPerPoint);
  return Math.max(earning.netPoints - keeps, 0);
}

/** What a sale paid in points, so a return can give them back. */
export interface SaleRedemption {
  readonly redeemedPoints: number;
  readonly redeemedCents: number;
  /** The points already given back by earlier returns. */
  readonly restoredPoints: number;
}

/**
 * Works out the points a return gives back to a customer who paid with points: the share of the points that matches what
 * all the returns gave back in points, rounded half up, less what was given back before. Returning everything gives back
 * every point.
 *
 * @param redemption what the sale paid in points and what was given back
 * @param refundedInPointsCents what all the returns of the sale gave back in points, this one included
 * @returns the points to give back; 0 or more
 */
export function pointsToRestore(redemption: SaleRedemption, refundedInPointsCents: number): number {
  if (redemption.redeemedCents <= 0) {
    return 0;
  }
  const refunded = BigInt(Math.min(refundedInPointsCents, redemption.redeemedCents));
  const total = BigInt(redemption.redeemedCents);
  const owed = Number((BigInt(redemption.redeemedPoints) * refunded * 2n + total) / (2n * total));
  return Math.max(owed - redemption.restoredPoints, 0);
}

/** What decides how much of a sale can be paid with points. */
export interface RedeemInput {
  readonly totalCents: number;
  /** What the goods of the sale cost with VAT, in cents; the points never take the sale below it. */
  readonly costCents: number;
  readonly balancePoints: number;
  readonly pointValueCents: number;
}

/**
 * Works out the most of a sale that can be paid with points (ADR 0101): never more than the balance, and never so much
 * that what comes in with money is less than what the goods cost. It is a whole number of points.
 *
 * @param input the total, the cost, the balance and the value of a point
 * @returns the most, in cents
 */
export function maxRedeemableCents(input: RedeemInput): number {
  const { totalCents, costCents, balancePoints, pointValueCents } = input;
  const roomCents = Math.max(totalCents - costCents, 0);
  const byBalance = Math.max(balancePoints, 0) * pointValueCents;
  const most = Math.min(roomCents, byBalance);
  return Math.floor(most / pointValueCents) * pointValueCents;
}

/**
 * Adds whole months to a moment, keeping the day when it exists: January 31 plus one month is the last day of February.
 *
 * @param from the moment, in ISO 8601
 * @param months how many
 * @returns the moment, in ISO 8601
 */
export function addMonths(from: string, months: number): string {
  const start = new Date(from);
  const target = new Date(start.getTime());
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return target.toISOString();
}

/** A lot of points: an earn or a restore, with what is left of it. */
interface Lot {
  readonly id: string;
  remaining: number;
  readonly expiresAt: string | null;
}

/** The points of a lot that expired and are still unspent: the ledger has to record them as expired. */
export interface DueExpiry {
  readonly lotId: string;
  readonly points: number;
  readonly expiresAt: string;
}

/** The ledger of a customer, worked out. */
export interface LedgerState {
  /** The sum of every movement; the balance the customer has. */
  readonly balancePoints: number;
  /** The lots that expired with points left, which have no expire movement yet. */
  readonly dueExpiries: readonly DueExpiry[];
}

/**
 * Reads the ledger of one customer (ADR 0101). The balance is the sum of the points. To know what expires, every movement
 * that takes points away uses the oldest lots first that had not expired when it happened (first in, first out); a lot
 * that reaches its date with points left is due to expire. A return can take back points already spent: the balance goes
 * below 0, and the next lot pays that debt first.
 *
 * @param entries every movement of the customer; movements at the same moment keep the order given, which is the order
 *   they were written in
 * @param asOf the moment to read the ledger at, in ISO 8601
 * @returns the balance and the lots due to expire
 */
export function readLedger(entries: readonly LoyaltyEntry[], asOf: string): LedgerState {
  // A stable sort: two movements of one sale share their moment, and a UUIDv7 does not say which came first.
  const sorted = [...entries].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const lots: Lot[] = [];
  const expired = new Set<string>();
  let debt = 0;
  let balancePoints = 0;
  for (const entry of sorted) {
    balancePoints += entry.points;
    if (entry.points > 0) {
      const lot: Lot = { id: entry.id, remaining: entry.points, expiresAt: entry.expiresAt };
      const paid = Math.min(debt, lot.remaining);
      lot.remaining -= paid;
      debt -= paid;
      lots.push(lot);
    } else if (entry.kind === 'expire' && entry.lotId !== null) {
      expired.add(entry.lotId);
      const lot = lots.find(({ id }) => id === entry.lotId);
      const taken = Math.min(lot?.remaining ?? 0, -entry.points);
      if (lot !== undefined) {
        lot.remaining -= taken;
      }
      debt += -entry.points - taken;
    } else {
      debt += consume(lots, -entry.points, entry.occurredAt);
    }
  }
  const dueExpiries = lots
    .filter((lot) => lot.expiresAt !== null && lot.expiresAt <= asOf && lot.remaining > 0 && !expired.has(lot.id))
    .map((lot) => ({ lotId: lot.id, points: lot.remaining, expiresAt: lot.expiresAt! }));
  return { balancePoints, dueExpiries };
}

/** Takes points from the oldest lots still alive at that moment; returns what no lot could cover. */
function consume(lots: Lot[], points: number, at: string): number {
  let needed = points;
  for (const lot of lots) {
    if (needed === 0) {
      break;
    }
    if (lot.remaining === 0 || (lot.expiresAt !== null && lot.expiresAt <= at)) {
      continue;
    }
    const taken = Math.min(lot.remaining, needed);
    lot.remaining -= taken;
    needed -= taken;
  }
  return needed;
}

/** The words of each kind of movement, for the customer screen. */
export const LOYALTY_KIND_WORDS: Readonly<Record<LoyaltyEntryKind, string>> = {
  earn: 'Ganados',
  reverse: 'Devolución',
  redeem: 'Canjeados',
  restore: 'Regresados',
  expire: 'Vencidos',
};

/**
 * Says how many points, in words.
 *
 * @param points the points
 * @returns «1 punto» or «12 puntos»
 */
export function describePoints(points: number): string {
  return `${points.toLocaleString('es-MX')} ${Math.abs(points) === 1 ? 'punto' : 'puntos'}`;
}

/**
 * Checks a list the owner typed.
 *
 * @param request what the screen sent
 * @returns the sentence to show, or null when it is fine
 */
export function priceListProblem(request: Pick<SavePriceListRequest, 'name' | 'discountBp' | 'specialPrices'>): string | null {
  const name = request.name.trim();
  if (name === '' || [...name].length > MAX_PRICE_LIST_NAME_LENGTH) {
    return `Escribe el nombre de la lista (hasta ${MAX_PRICE_LIST_NAME_LENGTH} letras).`;
  }
  if (!Number.isSafeInteger(request.discountBp) || request.discountBp < 0 || request.discountBp > MAX_LIST_DISCOUNT_BP) {
    return 'El descuento va de 0 % a 90 %.';
  }
  if (request.specialPrices.length > 2_000) {
    return 'Una lista tiene a lo más 2,000 precios especiales.';
  }
  if (request.specialPrices.some(({ unitPriceE4 }) => !Number.isSafeInteger(unitPriceE4) || unitPriceE4 <= 0)) {
    return 'Cada precio especial debe ser mayor que $0.';
  }
  if (new Set(request.specialPrices.map(({ productId }) => productId)).size !== request.specialPrices.length) {
    return 'Un producto aparece dos veces en los precios especiales.';
  }
  return null;
}
