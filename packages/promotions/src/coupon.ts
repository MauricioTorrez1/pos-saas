/**
 * The definition of a coupon (F3-15, ADR 0153), the check that the register, the panel and the core run alike, and the
 * promotion rule a coupon of a percent or an amount becomes. The shape is in
 * `packages/contracts/schemas/coupon.schema.json`; the Java twin is `CouponParser`, and both return the same code for
 * the same bad definition, as `cases/coupon-definition.json` proves.
 */
import {
  hasExactly,
  isBusinessDate,
  isCleanText,
  isIntegerBetween,
  isRecord,
  MAX_NAME_LENGTH,
  MAX_RULE_VALUE,
  UUID_V7,
} from './promotion-rule';
import type { StoredPromotionRule } from './promotion-evaluator';

/** Why a coupon definition was refused. The core uses the same codes. */
export type CouponErrorCode =
  | 'invalid_coupon'
  | 'unsupported_version'
  | 'invalid_code'
  | 'invalid_name'
  | 'invalid_usage'
  | 'invalid_validity'
  | 'invalid_limit'
  | 'invalid_benefit';

/** Tells why a coupon definition could not be used. */
export class CouponError extends Error {
  readonly code: CouponErrorCode;

  /**
   * @param code - The reason, as the shared cases name it.
   * @param message - A description for logs.
   */
  constructor(code: CouponErrorCode, message: string) {
    super(message);
    this.name = 'CouponError';
    this.code = code;
  }
}

/** What a coupon gives: it unlocks a rule marked `couponOnly`, or it takes a percent or an amount off the sale. */
export type CouponBenefit =
  | { readonly kind: 'rule'; readonly ruleId: string }
  | { readonly kind: 'percent_off'; readonly percentBp: number; readonly minOrderCents: number }
  | { readonly kind: 'amount_off'; readonly amountCents: number; readonly minOrderCents: number };

/** A coupon as the owner defined it. Its id travels beside it. */
export interface CouponDefinition {
  readonly schemaVersion: 1;
  /** What the customer says at the register: 3 to 24 of `A-Z`, `0-9` and `-`. */
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  /** `single_use`: one sale ever, and only with internet. `multi_use`: up to its limits, if it has any. */
  readonly usage: 'single_use' | 'multi_use';
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  /** How many sales may use it in total; null for no limit. Always null for `single_use`, whose limit is 1. */
  readonly maxRedemptions: number | null;
  /** How many sales of one customer may use it; null for no limit. Always null for `single_use`. */
  readonly maxPerBuyer: number | null;
  readonly benefit: CouponBenefit;
}

export const MAX_REDEMPTIONS = 1_000_000;
export const MAX_PER_BUYER = 1000;

const COUPON_FIELDS = ['schemaVersion', 'code', 'name', 'active', 'usage', 'validFrom', 'validUntil', 'maxRedemptions', 'maxPerBuyer', 'benefit'];
const COUPON_CODE = /^[A-Z0-9][A-Z0-9-]{2,23}$/;

function parseDay(value: unknown): string | null {
  if (value !== null && !isBusinessDate(value)) {
    throw new CouponError('invalid_validity', 'validFrom and validUntil must be real days written YYYY-MM-DD, or null');
  }
  return value;
}

function parseLimit(value: unknown, max: number): number | null {
  if (value !== null && !isIntegerBetween(value, 1, max)) {
    throw new CouponError('invalid_limit', `a limit is a whole number from 1 to ${max}, or null`);
  }
  return value;
}

function parseBenefit(value: unknown): CouponBenefit {
  const kind = isRecord(value) ? value.kind : undefined;
  if (!isRecord(value)) {
    throw new CouponError('invalid_benefit', 'a benefit is an object');
  }
  if (kind === 'rule' && hasExactly(value, ['kind', 'ruleId']) && typeof value.ruleId === 'string' && UUID_V7.test(value.ruleId)) {
    return { kind, ruleId: value.ruleId };
  }
  if (
    kind === 'percent_off' &&
    hasExactly(value, ['kind', 'percentBp', 'minOrderCents']) &&
    isIntegerBetween(value.percentBp, 1, 10_000) &&
    isIntegerBetween(value.minOrderCents, 0, MAX_RULE_VALUE)
  ) {
    return { kind, percentBp: value.percentBp, minOrderCents: value.minOrderCents };
  }
  if (
    kind === 'amount_off' &&
    hasExactly(value, ['kind', 'amountCents', 'minOrderCents']) &&
    isIntegerBetween(value.amountCents, 1, MAX_RULE_VALUE) &&
    isIntegerBetween(value.minOrderCents, 0, MAX_RULE_VALUE)
  ) {
    return { kind, amountCents: value.amountCents, minOrderCents: value.minOrderCents };
  }
  throw new CouponError('invalid_benefit', 'a benefit is a rule id, a percent from 1 to 10000 basis points or an amount, with its minimum');
}

/**
 * Checks a coupon definition the way the core does, in the same order, so both give the same code for the same
 * definition.
 *
 * @param definition - The parsed JSON of a definition, from the core, the panel or a shared case.
 * @returns The same definition, now typed.
 * @throws {CouponError} With the first problem found: the shape, the version, then each field in schema order, and
 *   last the limits of a single-use coupon.
 */
export function parseCoupon(definition: unknown): CouponDefinition {
  if (!isRecord(definition)) {
    throw new CouponError('invalid_coupon', 'a coupon is a JSON object');
  }
  if (definition.schemaVersion !== 1) {
    throw new CouponError('unsupported_version', 'this code knows version 1 of the coupons');
  }
  if (!hasExactly(definition, COUPON_FIELDS)) {
    throw new CouponError('invalid_coupon', `a coupon has exactly ${COUPON_FIELDS.join(', ')}`);
  }
  if (typeof definition.code !== 'string' || !COUPON_CODE.test(definition.code)) {
    throw new CouponError('invalid_code', 'a code has 3 to 24 of A-Z, 0-9 and -, and starts with a letter or a digit');
  }
  if (!isCleanText(definition.name, MAX_NAME_LENGTH)) {
    throw new CouponError('invalid_name', `a name has 1 to ${MAX_NAME_LENGTH} characters and no space at either end`);
  }
  if (typeof definition.active !== 'boolean') {
    throw new CouponError('invalid_coupon', 'active is true or false');
  }
  if (definition.usage !== 'single_use' && definition.usage !== 'multi_use') {
    throw new CouponError('invalid_usage', 'usage is single_use or multi_use');
  }
  const validFrom = parseDay(definition.validFrom);
  const validUntil = parseDay(definition.validUntil);
  if (validFrom !== null && validUntil !== null && validUntil < validFrom) {
    throw new CouponError('invalid_validity', 'validUntil comes before validFrom');
  }
  const maxRedemptions = parseLimit(definition.maxRedemptions, MAX_REDEMPTIONS);
  const maxPerBuyer = parseLimit(definition.maxPerBuyer, MAX_PER_BUYER);
  const benefit = parseBenefit(definition.benefit);
  if (definition.usage === 'single_use' && (maxRedemptions !== null || maxPerBuyer !== null)) {
    throw new CouponError('invalid_limit', 'a single-use coupon is used once, so it has no other limit');
  }
  return { schemaVersion: 1, code: definition.code, name: definition.name, active: definition.active, usage: definition.usage, validFrom, validUntil, maxRedemptions, maxPerBuyer, benefit };
}

/**
 * Turns what a cashier typed into the form codes are stored in: no spaces at the ends and in capitals, so «verano10 »
 * finds `VERANO10`. Only Latin letters change, as in Java's `Locale.ROOT`.
 *
 * @param typed - The code as it was typed.
 * @returns The code to look up.
 */
export function normalizeCouponCode(typed: string): string {
  return typed.replace(/^[ \t]+|[ \t]+$/g, '').replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

/**
 * The promotion rule a coupon of a percent or an amount becomes (ADR 0153): a discount on the whole sale that stacks,
 * so it applies after the automatic promotions, over what the sale still costs, and is spread over its lines by largest
 * remainder. Its id is the id of the coupon. The validity of the coupon was checked when it was claimed, so the rule
 * has none.
 *
 * @param couponId - The id of the coupon, which the lines of the sale record as the rule that applied.
 * @param coupon - The coupon.
 * @returns The rule, or null for a coupon that unlocks a rule of its own.
 */
export function couponPromotionRule(couponId: string, coupon: CouponDefinition): StoredPromotionRule | null {
  const { benefit } = coupon;
  if (benefit.kind === 'rule') {
    return null;
  }
  const action =
    benefit.kind === 'percent_off'
      ? { type: 'order_percent_off', percentBp: benefit.percentBp, minOrderCents: benefit.minOrderCents }
      : { type: 'order_amount_off', amountCents: benefit.amountCents, minOrderCents: benefit.minOrderCents };
  return {
    id: couponId,
    definition: {
      schemaVersion: 2,
      name: `Cupón ${coupon.code}`,
      active: true,
      priority: 0,
      stackable: true,
      validFrom: null,
      validUntil: null,
      target: { kind: 'all' },
      condition: { minQuantityMilli: 0 },
      action,
    },
  };
}

/**
 * Tells whether a register may accept a coupon without internet (ADR 0153): only one of many uses without limits,
 * because only the core can count a limit across registers.
 *
 * @param coupon - The coupon.
 * @returns `true` when it may be used offline once the register has validated it online.
 */
export function isOfflineEligible(coupon: CouponDefinition): boolean {
  return coupon.usage === 'multi_use' && coupon.maxRedemptions === null && coupon.maxPerBuyer === null;
}

/**
 * Tells whether a coupon is in force on a business day.
 *
 * @param coupon - The coupon.
 * @param businessDate - The day of the sale, `YYYY-MM-DD`, in the time zone of the business.
 * @returns `true` when it is active and the day is inside its range.
 */
export function isCouponInForce(coupon: CouponDefinition, businessDate: string): boolean {
  return coupon.active && (coupon.validFrom === null || businessDate >= coupon.validFrom) && (coupon.validUntil === null || businessDate <= coupon.validUntil);
}
