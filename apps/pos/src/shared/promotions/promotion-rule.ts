/**
 * The definition of a promotion, version 1 (F3-10, ADR 0141), and the check that the register and the core run alike.
 * The shape is in `packages/contracts/schemas/promotion-rule.schema.json`; the Java twin is `PromotionRuleParser`, and
 * both return the same error code for the same bad definition, as `cases/promotion-evaluation.json` proves.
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

/** Which lines a rule can apply to. Codes and brands are compared exactly. */
export type PromotionTarget =
  | { readonly kind: 'products'; readonly productIds: readonly string[] }
  | { readonly kind: 'categories'; readonly categoryCodes: readonly string[] }
  | { readonly kind: 'brands'; readonly brands: readonly string[] };

/** What a rule does to each line it wins. */
export type PromotionAction =
  | { readonly type: 'percent_off'; readonly percentBp: number }
  | { readonly type: 'amount_off'; readonly amountPerUnitE4: number }
  | { readonly type: 'price_override'; readonly unitPriceE4: number };

/** A promotion as the owner defined it. Its id travels beside it. */
export interface PromotionRuleDefinition {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly active: boolean;
  /** 0 to 1000; the higher wins. */
  readonly priority: number;
  /** Always false in version 1: one rule per line. */
  readonly stackable: false;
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

const RULE_FIELDS = ['schemaVersion', 'name', 'active', 'priority', 'stackable', 'validFrom', 'validUntil', 'target', 'condition', 'action'];
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BUSINESS_DATE = /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(body: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(body);
  return keys.length === fields.length && fields.every((field) => Object.hasOwn(body, field));
}

function isIntegerBetween(value: unknown, min: number, max: number): value is number {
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

function parseTarget(value: unknown): PromotionTarget {
  const isCode = (item: unknown): boolean => isCleanText(item, MAX_CODE_LENGTH);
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

function actionValue(body: Record<string, unknown>, field: string, min: number, max: number): number {
  const value = body[field];
  if (!hasExactly(body, ['type', field]) || !isIntegerBetween(value, min, max)) {
    throw new PromotionError('invalid_action_value', `${String(body.type)} needs only ${field}, from ${min} to ${max}`);
  }
  return value;
}

function parseAction(value: unknown): PromotionAction {
  const type = isRecord(value) ? value.type : undefined;
  if (!isRecord(value) || (type !== 'percent_off' && type !== 'amount_off' && type !== 'price_override')) {
    throw new PromotionError('unknown_action', 'version 1 knows percent_off, amount_off and price_override');
  }
  if (type === 'percent_off') {
    return { type, percentBp: actionValue(value, 'percentBp', 1, 10_000) };
  }
  if (type === 'amount_off') {
    return { type, amountPerUnitE4: actionValue(value, 'amountPerUnitE4', 1, MAX_RULE_VALUE) };
  }
  return { type, unitPriceE4: actionValue(value, 'unitPriceE4', 0, MAX_RULE_VALUE) };
}

/**
 * Checks a definition the way the core does, in the same order, so both give the same code for the same definition.
 *
 * @param definition - The parsed JSON of a definition, from the core or from a shared case.
 * @returns The same definition, now typed.
 * @throws {PromotionError} With the first problem found: the shape, the version, then each field in schema order.
 */
export function parsePromotionRule(definition: unknown): PromotionRuleDefinition {
  if (!isRecord(definition)) {
    throw new PromotionError('invalid_rule', 'a definition is a JSON object');
  }
  if (definition.schemaVersion !== 1) {
    throw new PromotionError('unsupported_version', 'this register knows version 1 of the promotion rules');
  }
  if (!hasExactly(definition, RULE_FIELDS)) {
    throw new PromotionError('invalid_rule', `a definition has exactly ${RULE_FIELDS.join(', ')}`);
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
  if (definition.stackable) {
    throw new PromotionError('stacking_not_supported', 'version 1 applies one rule per line');
  }
  return {
    schemaVersion: 1,
    name: definition.name,
    active: definition.active,
    priority: definition.priority,
    stackable: false,
    ...parseValidity(definition),
    target: parseTarget(definition.target),
    condition: parseCondition(definition.condition),
    action: parseAction(definition.action),
  };
}
