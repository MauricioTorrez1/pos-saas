/**
 * The definition of a promotion, versions 1 (F3-10, ADR 0141), 2 (F3-13, ADR 0144) and 3 (F3-15, ADR 0150), and the check that the register
 * and the core run alike. The shape is in `packages/contracts/schemas/promotion-rule.schema.json`; the Java twin is
 * `PromotionRuleParser`, and both return the same error code for the same bad definition, as
 * `cases/promotion-evaluation.json` proves.
 */

/** Why a definition or an evaluation was refused. The core uses the same codes. */
export type PromotionErrorCode =
  | 'invalid_rule'
  | 'unsupported_version'
  | 'invalid_name'
  | 'invalid_priority'
  | 'stacking_not_supported'
  | 'invalid_validity'
  | 'invalid_target'
  | 'invalid_condition'
  | 'unknown_action'
  | 'invalid_action_value'
  | 'invalid_time_zone'
  | 'invalid_moment';

/** Tells why a promotion rule or an evaluation could not be used. */
export class PromotionError extends Error {
  readonly code: PromotionErrorCode;

  /**
   * @param code - The reason, as the shared cases name it.
   * @param message - A description for logs.
   */
  constructor(code: PromotionErrorCode, message: string) {
    super(message);
    this.name = 'PromotionError';
    this.code = code;
  }
}

/** Which lines a rule can apply to. Codes and brands are compared exactly; `all` arrives with version 2. */
export type PromotionTarget =
  | { readonly kind: 'products'; readonly productIds: readonly string[] }
  | { readonly kind: 'categories'; readonly categoryCodes: readonly string[] }
  | { readonly kind: 'brands'; readonly brands: readonly string[] }
  | { readonly kind: 'all' };

/** A step of a volume price: from this quantity of the product on, each base unit costs this. */
export interface VolumeTier {
  readonly minQuantityMilli: number;
  readonly unitPriceE4: number;
}

/** A product of a combo and how much of it one combo takes. */
export interface BundleItem {
  readonly productId: string;
  readonly quantityMilli: number;
}

/**
 * What a rule does. The first four act on each line on its own; the last four act on a group of lines and their
 * discount is spread over them (ADR 0144). Version 1 knows only the first three.
 */
export type PromotionAction =
  | { readonly type: 'percent_off'; readonly percentBp: number }
  | { readonly type: 'amount_off'; readonly amountPerUnitE4: number }
  | { readonly type: 'price_override'; readonly unitPriceE4: number }
  | { readonly type: 'volume_price'; readonly tiers: readonly VolumeTier[] }
  | { readonly type: 'buy_x_pay_y'; readonly buyQuantity: number; readonly payQuantity: number }
  | { readonly type: 'bundle_price'; readonly items: readonly BundleItem[]; readonly bundlePriceCents: number }
  | { readonly type: 'order_percent_off'; readonly percentBp: number; readonly minOrderCents: number }
  | { readonly type: 'order_amount_off'; readonly amountCents: number; readonly minOrderCents: number };

/** The actions that act on a group of lines: their condition must be 0, because they count units their own way. */
export const GROUP_ACTIONS: ReadonlySet<PromotionAction['type']> = new Set(['buy_x_pay_y', 'bundle_price', 'order_percent_off', 'order_amount_off']);

/** The actions that may stack: those that take something off what the line already costs. A new price never stacks. */
export const STACKABLE_ACTIONS: ReadonlySet<PromotionAction['type']> = new Set(['percent_off', 'amount_off', 'order_percent_off', 'order_amount_off']);

/** A promotion as the owner defined it. Its id travels beside it. */
export interface PromotionRuleDefinition {
  readonly schemaVersion: 1 | 2 | 3;
  readonly name: string;
  readonly active: boolean;
  /** 0 to 1000; the higher wins. */
  readonly priority: number;
  /**
   * False: the line takes no other rule that does not stack. True (version 2 only): it applies on top of what the line
   * already has, after every rule that does not stack (ADR 0144).
   */
  readonly stackable: boolean;
  /**
   * Version 3 only, and always there: true when the rule applies only to a sale whose coupon unlocks it (F3-15, ADR
   * 0150). Versions 1 and 2 never have it, so their definitions read back exactly as they were written.
   */
  readonly couponOnly?: boolean;
  /** First business day, `YYYY-MM-DD`, or null for since always. */
  readonly validFrom: string | null;
  /** Last business day, included, or null for no end. */
  readonly validUntil: string | null;
  readonly target: PromotionTarget;
  /** Every line of the same product counts together towards the minimum, in thousandths of its base unit. */
  readonly condition: { readonly minQuantityMilli: number };
  readonly action: PromotionAction;
}

export const MAX_PRIORITY = 1000;
export const MAX_NAME_LENGTH = 120;
export const MAX_CODE_LENGTH = 60;
export const MAX_PRODUCTS = 500;
export const MAX_CODES = 100;
/** The largest minimum quantity, amount off or new price a rule may carry. */
export const MAX_RULE_VALUE = 1_000_000_000_000;
/** The most steps of a volume price. */
export const MAX_TIERS = 10;
/** The most products of a combo. */
export const MAX_BUNDLE_ITEMS = 20;
/** The largest group of a buy-X-pay-Y. */
export const MAX_GROUP_QUANTITY = 1000;

const RULE_FIELDS = ['schemaVersion', 'name', 'active', 'priority', 'stackable', 'validFrom', 'validUntil', 'target', 'condition', 'action'];
const VERSION_3_FIELDS = [...RULE_FIELDS, 'couponOnly'];
/** A UUIDv7 in lowercase, as the register and the core write ids. */
export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BUSINESS_DATE = /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/;

/**
 * @param value - Anything parsed from JSON.
 * @returns `true` for a plain object (not null, not an array).
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param body - A JSON object.
 * @param fields - The fields it must have.
 * @returns `true` when it has those fields and no other.
 */
export function hasExactly(body: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(body);
  return keys.length === fields.length && fields.every((field) => Object.hasOwn(body, field));
}

/**
 * @param value - Anything parsed from JSON.
 * @param min - The smallest value allowed.
 * @param max - The largest value allowed.
 * @returns `true` for a safe integer in the range, both ends included.
 */
export function isIntegerBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/**
 * Tells whether a text is clean: 1 to `maxLength` UTF-16 units, no control characters and no space at either end. Java
 * checks the same characters, so a name never passes in one language and fails in the other.
 */
export function isCleanText(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) {
      return false;
    }
  }
  return value.charCodeAt(0) !== 0x20 && value.charCodeAt(value.length - 1) !== 0x20;
}

/**
 * Tells whether a text is a real business day written `YYYY-MM-DD` between 2000 and 2099.
 *
 * @param value - The candidate.
 * @returns `true` for `2027-05-31`, `false` for `2027-02-30` or `2027-5-1`.
 */
export function isBusinessDate(value: unknown): value is string {
  if (typeof value !== 'string' || !BUSINESS_DATE.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseDay(value: unknown): string | null {
  if (value !== null && !isBusinessDate(value)) {
    throw new PromotionError('invalid_validity', 'validFrom and validUntil must be real days written YYYY-MM-DD, or null');
  }
  return value;
}

function parseValidity(body: Record<string, unknown>): { validFrom: string | null; validUntil: string | null } {
  const validFrom = parseDay(body.validFrom);
  const validUntil = parseDay(body.validUntil);
  if (validFrom !== null && validUntil !== null && validUntil < validFrom) {
    throw new PromotionError('invalid_validity', 'validUntil comes before validFrom');
  }
  return { validFrom, validUntil };
}

function parseList(value: unknown, maxItems: number, isItem: (item: unknown) => boolean): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxItems || !value.every(isItem)) {
    throw new PromotionError('invalid_target', `a target needs 1 to ${maxItems} valid entries`);
  }
  if (new Set(value).size !== value.length) {
    throw new PromotionError('invalid_target', 'a target names the same entry twice');
  }
  return value as string[];
}

function parseTarget(value: unknown, version: 1 | 2): PromotionTarget {
  const isCode = (item: unknown): boolean => isCleanText(item, MAX_CODE_LENGTH);
  if (version === 2 && isRecord(value) && value.kind === 'all' && hasExactly(value, ['kind'])) {
    return { kind: 'all' };
  }
  if (isRecord(value) && value.kind === 'products' && hasExactly(value, ['kind', 'productIds'])) {
    return { kind: 'products', productIds: parseList(value.productIds, MAX_PRODUCTS, (item) => typeof item === 'string' && UUID_V7.test(item)) };
  }
  if (isRecord(value) && value.kind === 'categories' && hasExactly(value, ['kind', 'categoryCodes'])) {
    return { kind: 'categories', categoryCodes: parseList(value.categoryCodes, MAX_CODES, isCode) };
  }
  if (isRecord(value) && value.kind === 'brands' && hasExactly(value, ['kind', 'brands'])) {
    return { kind: 'brands', brands: parseList(value.brands, MAX_CODES, isCode) };
  }
  throw new PromotionError('invalid_target', 'a target is products, categories or brands, each with its list and nothing else');
}

function parseCondition(value: unknown): { minQuantityMilli: number } {
  if (!isRecord(value) || !hasExactly(value, ['minQuantityMilli']) || !isIntegerBetween(value.minQuantityMilli, 0, MAX_RULE_VALUE)) {
    throw new PromotionError('invalid_condition', `the condition is only minQuantityMilli, from 0 to ${MAX_RULE_VALUE}`);
  }
  return { minQuantityMilli: value.minQuantityMilli };
}

const VERSION_1_ACTIONS = ['percent_off', 'amount_off', 'price_override'];
const VERSION_2_ACTIONS = [...VERSION_1_ACTIONS, 'volume_price', 'buy_x_pay_y', 'bundle_price', 'order_percent_off', 'order_amount_off'];

function invalidValue(type: string): PromotionError {
  return new PromotionError('invalid_action_value', `${type} has a field it does not know, lacks one, or one is out of range`);
}

/** Reads the fields of an action, which must be exactly these, each a whole number within its range. */
function actionValues(body: Record<string, unknown>, ranges: Readonly<Record<string, readonly [number, number]>>): Record<string, number> {
  const fields = Object.keys(ranges);
  if (!hasExactly(body, ['type', ...fields])) {
    throw invalidValue(String(body.type));
  }
  const values: Record<string, number> = {};
  for (const field of fields) {
    const [min, max] = ranges[field]!;
    if (!isIntegerBetween(body[field], min, max)) {
      throw invalidValue(String(body.type));
    }
    values[field] = body[field];
  }
  return values;
}

/** Reads a list of objects with exactly these whole-number or text fields. */
function objectList(value: unknown, minItems: number, maxItems: number, type: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems || !value.every(isRecord)) {
    throw invalidValue(type);
  }
  return value;
}

function parseTiers(body: Record<string, unknown>): PromotionAction {
  if (!hasExactly(body, ['type', 'tiers'])) {
    throw invalidValue('volume_price');
  }
  const tiers = objectList(body.tiers, 1, MAX_TIERS, 'volume_price').map((tier): VolumeTier => {
    const { minQuantityMilli, unitPriceE4 } = tier;
    if (!hasExactly(tier, ['minQuantityMilli', 'unitPriceE4']) || !isIntegerBetween(minQuantityMilli, 1, MAX_RULE_VALUE) || !isIntegerBetween(unitPriceE4, 0, MAX_RULE_VALUE)) {
      throw invalidValue('volume_price');
    }
    return { minQuantityMilli, unitPriceE4 };
  });
  // Each step asks for more and charges less, so the step a quantity reaches is never ambiguous.
  for (let index = 1; index < tiers.length; index += 1) {
    if (tiers[index]!.minQuantityMilli <= tiers[index - 1]!.minQuantityMilli || tiers[index]!.unitPriceE4 >= tiers[index - 1]!.unitPriceE4) {
      throw invalidValue('volume_price');
    }
  }
  return { type: 'volume_price', tiers };
}

function parseBundle(body: Record<string, unknown>): PromotionAction {
  if (!hasExactly(body, ['type', 'items', 'bundlePriceCents']) || !isIntegerBetween(body.bundlePriceCents, 0, MAX_RULE_VALUE)) {
    throw invalidValue('bundle_price');
  }
  const items = objectList(body.items, 2, MAX_BUNDLE_ITEMS, 'bundle_price').map((item): BundleItem => {
    const { productId, quantityMilli } = item;
    if (!hasExactly(item, ['productId', 'quantityMilli']) || typeof productId !== 'string' || !UUID_V7.test(productId) || !isIntegerBetween(quantityMilli, 1, MAX_RULE_VALUE)) {
      throw invalidValue('bundle_price');
    }
    return { productId, quantityMilli };
  });
  if (new Set(items.map((item) => item.productId)).size !== items.length) {
    throw invalidValue('bundle_price');
  }
  return { type: 'bundle_price', items, bundlePriceCents: body.bundlePriceCents };
}

function parseBuyXPayY(body: Record<string, unknown>): PromotionAction {
  const { buyQuantity, payQuantity } = actionValues(body, { buyQuantity: [2, MAX_GROUP_QUANTITY], payQuantity: [1, MAX_GROUP_QUANTITY - 1] });
  if (payQuantity! >= buyQuantity!) {
    throw invalidValue('buy_x_pay_y');
  }
  return { type: 'buy_x_pay_y', buyQuantity: buyQuantity!, payQuantity: payQuantity! };
}

function parseAction(value: unknown, version: 1 | 2): PromotionAction {
  const type = isRecord(value) ? value.type : undefined;
  const known = version === 1 ? VERSION_1_ACTIONS : VERSION_2_ACTIONS;
  if (!isRecord(value) || typeof type !== 'string' || !known.includes(type)) {
    throw new PromotionError('unknown_action', `version ${version} knows ${known.join(', ')}`);
  }
  switch (type) {
    case 'percent_off':
      return { type, percentBp: actionValues(value, { percentBp: [1, 10_000] }).percentBp! };
    case 'amount_off':
      return { type, amountPerUnitE4: actionValues(value, { amountPerUnitE4: [1, MAX_RULE_VALUE] }).amountPerUnitE4! };
    case 'price_override':
      return { type, unitPriceE4: actionValues(value, { unitPriceE4: [0, MAX_RULE_VALUE] }).unitPriceE4! };
    case 'volume_price':
      return parseTiers(value);
    case 'buy_x_pay_y':
      return parseBuyXPayY(value);
    case 'bundle_price':
      return parseBundle(value);
    case 'order_percent_off': {
      const values = actionValues(value, { percentBp: [1, 10_000], minOrderCents: [0, MAX_RULE_VALUE] });
      return { type, percentBp: values.percentBp!, minOrderCents: values.minOrderCents! };
    }
    default: {
      const values = actionValues(value, { amountCents: [1, MAX_RULE_VALUE], minOrderCents: [0, MAX_RULE_VALUE] });
      return { type: 'order_amount_off', amountCents: values.amountCents!, minOrderCents: values.minOrderCents! };
    }
  }
}

/**
 * The checks that look at more than one field of a version 2 rule, in this order: a group action counts its own units,
 * a combo names its products in its target too, and a new price never stacks.
 */
function checkVersion2(definition: PromotionRuleDefinition): void {
  const { action, condition, target, stackable } = definition;
  if (GROUP_ACTIONS.has(action.type) && condition.minQuantityMilli !== 0) {
    throw new PromotionError('invalid_condition', `${action.type} counts its own units, so its minQuantityMilli is 0`);
  }
  if (action.type === 'bundle_price') {
    const named = target.kind === 'products' ? new Set(target.productIds) : new Set<string>();
    if (target.kind !== 'products' || named.size !== action.items.length || !action.items.every((item) => named.has(item.productId))) {
      throw new PromotionError('invalid_target', 'a combo targets exactly the products of its items');
    }
  }
  if (stackable && !STACKABLE_ACTIONS.has(action.type)) {
    throw new PromotionError('stacking_not_supported', `${action.type} sets what a line costs, so it never stacks`);
  }
}

/**
 * Checks a definition the way the core does, in the same order, so both give the same code for the same definition.
 *
 * @param definition - The parsed JSON of a definition, from the core or from a shared case.
 * @returns The same definition, now typed.
 * @throws {PromotionError} With the first problem found: the shape, the version, then each field in schema order
 *   (couponOnly right after stackable), and for versions 2 and 3 the checks across fields last.
 */
export function parsePromotionRule(definition: unknown): PromotionRuleDefinition {
  if (!isRecord(definition)) {
    throw new PromotionError('invalid_rule', 'a definition is a JSON object');
  }
  const version = definition.schemaVersion;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new PromotionError('unsupported_version', 'this register knows versions 1, 2 and 3 of the promotion rules');
  }
  const fields = version === 3 ? VERSION_3_FIELDS : RULE_FIELDS;
  if (!hasExactly(definition, fields)) {
    throw new PromotionError('invalid_rule', `a definition of version ${version} has exactly ${fields.join(', ')}`);
  }
  if (!isCleanText(definition.name, MAX_NAME_LENGTH)) {
    throw new PromotionError('invalid_name', `a name has 1 to ${MAX_NAME_LENGTH} characters and no space at either end`);
  }
  if (typeof definition.active !== 'boolean') {
    throw new PromotionError('invalid_rule', 'active is true or false');
  }
  if (!isIntegerBetween(definition.priority, 0, MAX_PRIORITY)) {
    throw new PromotionError('invalid_priority', `a priority is a whole number from 0 to ${MAX_PRIORITY}`);
  }
  if (typeof definition.stackable !== 'boolean') {
    throw new PromotionError('invalid_rule', 'stackable is true or false');
  }
  if (version === 1 && definition.stackable) {
    throw new PromotionError('stacking_not_supported', 'version 1 applies one rule per line');
  }
  if (version === 3 && typeof definition.couponOnly !== 'boolean') {
    throw new PromotionError('invalid_rule', 'couponOnly is true or false');
  }
  // Version 3 is version 2 plus couponOnly: the same targets, actions and checks.
  const shape = version === 1 ? 1 : 2;
  const parsed: PromotionRuleDefinition = {
    schemaVersion: version,
    name: definition.name,
    active: definition.active,
    priority: definition.priority,
    stackable: definition.stackable,
    ...(version === 3 ? { couponOnly: definition.couponOnly as boolean } : {}),
    ...parseValidity(definition),
    target: parseTarget(definition.target, shape),
    condition: parseCondition(definition.condition),
    action: parseAction(definition.action, shape),
  };
  if (shape === 2) {
    checkVersion2(parsed);
  }
  return parsed;
}
