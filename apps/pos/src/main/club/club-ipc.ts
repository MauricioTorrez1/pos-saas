import {
  CLUB_CHANNELS,
  MAX_PRICE_LIST_NAME_LENGTH,
  MAX_TRADE_LENGTH,
  type ClubChangeResult,
  type ClubMember,
  type ClubReport,
  type ClubSettings,
  type CustomerPrices,
  type LoyaltySummary,
  type PriceList,
  type RedeemOptions,
  type SaveClubSettingsRequest,
  type SaveMemberRequest,
  type SavePriceListRequest,
} from '../../shared/club';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { ClubBook } from './club-book';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** More products than any sale has, so a broken screen cannot make one request hold the main process. */
const MAX_PRODUCTS_TO_PRICE = 500;
/** More special prices than a list accepts, so the book answers with the real limit. */
const MAX_SPECIAL_PRICES = 2_001;

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${what}`);
  }
  return value as Record<string, unknown>;
}

function uuid(value: unknown, what: string): string {
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw new TypeError(`Expected the UUIDv7 of ${what}`);
  }
  return value;
}

function integer(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`Expected ${what} as a whole number`);
  }
  return value;
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`Expected whether ${what}`);
  }
  return value;
}

function ownerPin(value: unknown): { ownerPin?: string } {
  if (value === undefined || value === null || value === '') {
    return {};
  }
  if (typeof value !== 'string' || value.length > 8) {
    throw new TypeError('Expected the PIN of an owner as text of at most 8 characters');
  }
  return { ownerPin: value };
}

/**
 * Checks the settings that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request, with only the known fields
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseSaveSettings(value: unknown): SaveClubSettingsRequest {
  const body = record(value, 'the club settings');
  const settings = record(body.settings, 'the club settings');
  const parsed: ClubSettings = {
    pointsEnabled: flag(settings.pointsEnabled, 'points are on'),
    centsPerPoint: integer(settings.centsPerPoint, 'the cents per point'),
    pointValueCents: integer(settings.pointValueCents, 'the value of a point'),
    expiryMonths: integer(settings.expiryMonths, 'the months until points expire'),
    marginFloorBp: integer(settings.marginFloorBp, 'the margin floor'),
  };
  return { settings: parsed, ...ownerPin(body.ownerPin) };
}

/**
 * Checks a price list that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request, with only the known fields
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseSavePriceList(value: unknown): SavePriceListRequest {
  const body = record(value, 'a price list');
  if (typeof body.name !== 'string' || body.name.length > MAX_PRICE_LIST_NAME_LENGTH + 40) {
    throw new TypeError('Expected the name of the list');
  }
  if (!Array.isArray(body.specialPrices) || body.specialPrices.length > MAX_SPECIAL_PRICES) {
    throw new TypeError('Expected the special prices of the list');
  }
  return {
    ...(body.priceListId === undefined || body.priceListId === null ? {} : { priceListId: uuid(body.priceListId, 'a price list') }),
    name: body.name,
    discountBp: integer(body.discountBp, 'the discount'),
    isActive: flag(body.isActive, 'the list is active'),
    specialPrices: body.specialPrices.map((item: unknown) => {
      const special = record(item, 'a special price');
      return { productId: uuid(special.productId, 'a product'), unitPriceE4: integer(special.unitPriceE4, 'a special price') };
    }),
    ...ownerPin(body.ownerPin),
  };
}

/**
 * Checks a membership that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request, with only the known fields
 * @throws TypeError if a field is missing or of the wrong type
 */
export function parseSaveMember(value: unknown): SaveMemberRequest {
  const body = record(value, 'a club member');
  if (body.trade !== null && body.trade !== undefined && (typeof body.trade !== 'string' || body.trade.length > MAX_TRADE_LENGTH + 40)) {
    throw new TypeError('Expected the trade as a text');
  }
  return {
    customerId: uuid(body.customerId, 'a customer'),
    trade: typeof body.trade === 'string' ? body.trade : null,
    priceListId: body.priceListId === null || body.priceListId === undefined ? null : uuid(body.priceListId, 'a price list'),
    isActive: flag(body.isActive, 'the member is active'),
    ...ownerPin(body.ownerPin),
  };
}

/**
 * Registers the club channels (F2-06). Anyone signed in reads; the book asks for the owner to change the rules, the lists
 * and the members.
 *
 * @param answerSignedIn answers a channel only when somebody is signed in
 * @param book the club
 */
export function registerClubHandlers(answerSignedIn: AnswerSignedInWithUser, book: ClubBook): void {
  answerSignedIn(CLUB_CHANNELS.settings, (): ClubSettings => book.settings());
  answerSignedIn(CLUB_CHANNELS.saveSettings, (value, user): ClubChangeResult<ClubSettings> => book.saveSettings(parseSaveSettings(value), user));
  answerSignedIn(CLUB_CHANNELS.priceLists, (): PriceList[] => book.priceLists());
  answerSignedIn(CLUB_CHANNELS.savePriceList, (value, user): ClubChangeResult<PriceList> => book.savePriceList(parseSavePriceList(value), user));
  answerSignedIn(CLUB_CHANNELS.members, (): ClubMember[] => book.members());
  answerSignedIn(CLUB_CHANNELS.saveMember, (value, user): ClubChangeResult<ClubMember> => book.saveMember(parseSaveMember(value), user));
  answerSignedIn(CLUB_CHANNELS.summary, (value): LoyaltySummary => book.summary(uuid(value, 'a customer')));
  answerSignedIn(CLUB_CHANNELS.pricesFor, (value): CustomerPrices | null => {
    const body = record(value, 'the products to price');
    if (!Array.isArray(body.productIds) || body.productIds.length > MAX_PRODUCTS_TO_PRICE) {
      throw new TypeError('Expected the products of the sale');
    }
    return book.pricesFor(uuid(body.customerId, 'a customer'), body.productIds.map((id: unknown) => uuid(id, 'a product')));
  });
  answerSignedIn(CLUB_CHANNELS.redeemOptions, (value): RedeemOptions | null => book.redeemOptions(uuid(value, 'a sale')));
  answerSignedIn(CLUB_CHANNELS.report, (): ClubReport => book.report());
}
