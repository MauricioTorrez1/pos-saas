import type { TaxFactor, Unit } from '@pos-saas/money';

import type { CustomerFiscal } from '../../shared/customers';
import type { ModifierGroup, RecipeIngredient } from '../../shared/composition';
import type { ProductCompositionState } from '../local-store/composition-writer';
import { SyncProtocolError } from './sync-protocol';

/** The most changes the core sends in one page. */
export const MAX_PULL_PAGE_SIZE = 500;

/** The cursor of a register that has never pulled. */
export const INITIAL_CURSOR = '0';

const CURSOR_PATTERN = /^(0|[1-9][0-9]{0,15})$/;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNITS: readonly string[] = ['piece', 'meter', 'kilogram', 'liter'];
const TAX_FACTORS: readonly string[] = ['rate', 'exempt'];
const TRACKINGS: readonly string[] = ['none', 'lot', 'serial'];
const PRESCRIPTIONS = ['none', 'required', 'retained'] as const;
const ROLES: readonly string[] = ['owner', 'manager', 'cashier'];
const RESOLVED_AT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$/;
const PERMISSION_ID = /^[a-z]+(\.[a-z]+)+$/;

/** A product with its price, as the core publishes it. Its id is the `entityId` of the change. */
export interface ProductState {
  readonly name: string;
  readonly baseUnit: Unit;
  readonly unitPriceE4: number;
  readonly taxFactor: TaxFactor;
  readonly taxRateBp: number;
  readonly barcodes: readonly string[];
  /** How its stock is followed (ADR 0148); absent from a core older than F4-16, so the register keeps its own. */
  readonly tracking?: 'none' | 'lot' | 'serial';
  /** Whether the buyer's age is confirmed (F4-20); absent from a core older than F4-20. */
  readonly ageRestricted?: boolean;
  /** Whether a sale asks for the prescription (F4-21, ADR 0157); absent from a core older than V58. */
  readonly prescription?: 'none' | 'required' | 'retained';
  /**
   * Whether it is rung up, its recipe and its groups of options (F4-13, F4-14, ADR 0152); absent from a core older than
   * V51, so the register keeps what it has.
   */
  readonly composition?: ProductCompositionState;
}

/** A person and what the register lets them do. Its id is the `entityId` of the change. */
export interface StaffMemberState {
  readonly displayName: string;
  readonly role: 'owner' | 'manager' | 'cashier';
  readonly permissions: readonly string[];
  readonly active: boolean;
}

/** What the owner decided about something this register sent that the core could not apply as it arrived (E1-19). Its id is the `entityId`. */
export interface ReviewResolutionState {
  /** A quarantined operation (its id is the `opId`) or a price discrepancy (its id is the `changeId`). */
  readonly kind: 'quarantine' | 'discrepancy';
  readonly resolution: 'accepted' | 'rejected' | 'corrected';
  readonly operationType: string;
  /** The owner's words. Always present when the item was rejected or corrected. */
  readonly reason: string | null;
  readonly resolvedAt: string;
}

/** A customer as the core keeps it (F2-04, ADR 0092). Its id is the `entityId`; an erased one arrives with its personal fields empty. */
export interface CustomerState {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly fiscal: CustomerFiscal | null;
  readonly notes: string | null;
  readonly isActive: boolean;
  readonly erased: boolean;
  readonly privacyNoticeVersion: number;
  readonly privacyAcceptedAt: string;
  readonly revision: number;
  /** What the customer may owe on credit; absent from a core older than ADR 0097, which keeps the local limit. */
  readonly creditLimitCents?: number;
}

/** A supplier as the core keeps it (F2-11, ADR 0089). Its id is the `entityId`. The register keeps the highest revision. */
export interface SupplierPullState {
  readonly name: string;
  readonly contact: string | null;
  readonly notes: string | null;
  readonly isActive: boolean;
  readonly paymentTermsDays: number;
  readonly leadTimeDays: number | null;
  readonly revision: number;
}

/**
 * One movement of the account of a customer, written by any register (F2-09, F2-10, ADR 0097). Its id is the `entityId`;
 * an entry never changes, so the register keeps the first copy it has.
 */
export interface AccountEntryState {
  readonly customerId: string;
  readonly kind: 'charge' | 'payment' | 'refund';
  readonly amountCents: number;
  readonly occurredAt: string;
  readonly saleId: string | null;
  readonly method: 'cash' | 'transfer' | 'card_manual' | null;
}

/** One movement of the points of a customer, written by any register (F2-06, ADR 0101). Its id is the `entityId`. */
export interface LoyaltyEntryState {
  readonly customerId: string;
  readonly kind: 'earn' | 'reverse' | 'redeem' | 'restore' | 'expire';
  readonly points: number;
  readonly occurredAt: string;
  readonly expiresAt: string | null;
  readonly lotId: string | null;
  readonly saleId: string | null;
  readonly returnId: string | null;
  readonly accountPaymentId: string | null;
  readonly valueCents: number | null;
}

/**
 * A promotion rule of the business (F3-10, ADR 0141). Its id is the `entityId`. The definition is kept as it arrived: the
 * evaluator checks it and skips one of a version this register does not know, instead of stopping the pull for it.
 */
export interface PromotionRuleState {
  readonly revision: number;
  readonly definition: Readonly<Record<string, unknown>>;
}

/** One change of the feed of the core. A deletion has no state: it is a tombstone. */
export type PullChange =
  | { readonly seq: number; readonly entityType: 'product'; readonly entityId: string; readonly deleted: false; readonly payload: ProductState }
  | { readonly seq: number; readonly entityType: 'product'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'staff_member'; readonly entityId: string; readonly deleted: false; readonly payload: StaffMemberState }
  | { readonly seq: number; readonly entityType: 'staff_member'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'review_resolution'; readonly entityId: string; readonly deleted: false; readonly payload: ReviewResolutionState }
  | { readonly seq: number; readonly entityType: 'review_resolution'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'customer'; readonly entityId: string; readonly deleted: false; readonly payload: CustomerState }
  | { readonly seq: number; readonly entityType: 'customer'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'supplier'; readonly entityId: string; readonly deleted: false; readonly payload: SupplierPullState }
  | { readonly seq: number; readonly entityType: 'supplier'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'account_entry'; readonly entityId: string; readonly deleted: false; readonly payload: AccountEntryState }
  | { readonly seq: number; readonly entityType: 'account_entry'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'loyalty_entry'; readonly entityId: string; readonly deleted: false; readonly payload: LoyaltyEntryState }
  | { readonly seq: number; readonly entityType: 'loyalty_entry'; readonly entityId: string; readonly deleted: true }
  | { readonly seq: number; readonly entityType: 'promotion_rule'; readonly entityId: string; readonly deleted: false; readonly payload: PromotionRuleState }
  | { readonly seq: number; readonly entityType: 'promotion_rule'; readonly entityId: string; readonly deleted: true };

/** One page of the feed. */
export interface PullPage {
  readonly changes: readonly PullChange[];
  /** What to ask for next. The register stores it as received and never computes with it. */
  readonly nextCursor: string;
  /** Whether more changes were waiting when the page was read. */
  readonly hasMore: boolean;
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SyncProtocolError(`${where} is not an object`);
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, where: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new SyncProtocolError(`${where} is not a whole number from ${min} to ${max}`);
  }
  return value;
}

function text(value: unknown, where: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new SyncProtocolError(`${where} is not a text of 1 to ${maxLength} characters`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly string[], where: string): T {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new SyncProtocolError(`${where} is not one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function parseProduct(value: unknown): ProductState {
  const body = record(value, 'a product payload');
  const taxFactor = oneOf<TaxFactor>(body.taxFactor, TAX_FACTORS, 'taxFactor');
  const taxRateBp = integer(body.taxRateBp, 'taxRateBp', 0, 10_000);
  if (taxFactor === 'exempt' && taxRateBp !== 0) {
    throw new SyncProtocolError('an exempt product has a rate of 0');
  }
  if (!Array.isArray(body.barcodes) || body.barcodes.length > 20) {
    throw new SyncProtocolError('barcodes is not a list of at most 20 codes');
  }
  const barcodes = body.barcodes.map((code, index) => text(code, `barcode ${index}`, 64));
  if (new Set(barcodes).size !== barcodes.length) {
    throw new SyncProtocolError('barcodes has a repeated code');
  }
  if ((body.tracking === undefined) !== (body.ageRestricted === undefined)) {
    throw new SyncProtocolError('tracking and ageRestricted come together');
  }
  if (body.prescription !== undefined && body.tracking === undefined) {
    throw new SyncProtocolError('prescription comes with tracking');
  }
  return {
    name: text(body.name, 'name', 200),
    baseUnit: oneOf<Unit>(body.baseUnit, UNITS, 'baseUnit'),
    unitPriceE4: integer(body.unitPriceE4, 'unitPriceE4', 0, Number.MAX_SAFE_INTEGER),
    taxFactor,
    taxRateBp,
    barcodes,
    ...(body.tracking === undefined ? {} : { tracking: oneOf<'none' | 'lot' | 'serial'>(body.tracking, TRACKINGS, 'tracking') }),
    ...(body.ageRestricted === undefined ? {} : { ageRestricted: flag(body.ageRestricted, 'ageRestricted') }),
    ...(body.prescription === undefined ? {} : { prescription: oneOf<'none' | 'required' | 'retained'>(body.prescription, PRESCRIPTIONS, 'prescription') }),
    ...parseComposition(body),
  };
}

/** The three fields of the composition come together or not at all (ADR 0152). */
function parseComposition(body: Record<string, unknown>): { composition?: ProductCompositionState } {
  const present = [body.sellable, body.recipe, body.modifierGroups].filter((field) => field !== undefined).length;
  if (present === 0) {
    return {};
  }
  if (present !== 3) {
    throw new SyncProtocolError('sellable, recipe and modifierGroups come together');
  }
  if (!Array.isArray(body.modifierGroups) || body.modifierGroups.length > 10) {
    throw new SyncProtocolError('modifierGroups is not a list of at most 10 groups');
  }
  return {
    composition: {
      sellable: flag(body.sellable, 'sellable'),
      recipe: parseIngredients(body.recipe, 'recipe'),
      modifierGroups: body.modifierGroups.map((value, index) => parseGroup(value, `modifier group ${index}`)),
    },
  };
}

function parseGroup(value: unknown, where: string): ModifierGroup {
  const group = record(value, where);
  if (!Array.isArray(group.options) || group.options.length === 0 || group.options.length > 30) {
    throw new SyncProtocolError(`${where} has no list of 1 to 30 options`);
  }
  const minSelections = integer(group.minSelections, `${where} minSelections`, 0, 30);
  const maxSelections = integer(group.maxSelections, `${where} maxSelections`, 1, 30);
  if (minSelections > maxSelections) {
    throw new SyncProtocolError(`${where} asks for more options than it allows`);
  }
  return {
    id: matching(group.id, UUID_V7, `${where} id`),
    name: text(group.name, `${where} name`, 60),
    minSelections,
    maxSelections,
    options: group.options.map((option, index) => {
      const body = record(option, `${where} option ${index}`);
      return {
        id: matching(body.id, UUID_V7, `${where} option ${index} id`),
        name: text(body.name, `${where} option ${index} name`, 60),
        priceCents: integer(body.priceCents, `${where} option ${index} priceCents`, 0, 100_000_000),
        ingredients: parseIngredients(body.ingredients, `${where} option ${index} ingredients`),
      };
    }),
  };
}

function parseIngredients(value: unknown, where: string): RecipeIngredient[] {
  if (!Array.isArray(value) || value.length > 30) {
    throw new SyncProtocolError(`${where} is not a list of at most 30 ingredients`);
  }
  return value.map((item, index) => {
    const body = record(item, `${where} ${index}`);
    return {
      ingredientId: matching(body.ingredientId, UUID_V7, `${where} ${index} ingredientId`),
      unit: oneOf<Unit>(body.unit, UNITS, `${where} ${index} unit`),
      quantityMilli: integer(body.quantityMilli, `${where} ${index} quantityMilli`, 1, 1_000_000),
    };
  });
}

function flag(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new SyncProtocolError(`${field} is not true or false`);
  }
  return value;
}

function parseStaffMember(value: unknown): StaffMemberState {
  const body = record(value, 'a staff member payload');
  if (!Array.isArray(body.permissions) || body.permissions.length > 64) {
    throw new SyncProtocolError('permissions is not a list of at most 64 permissions');
  }
  const permissions = body.permissions.map((permission, index) => {
    if (typeof permission !== 'string' || !PERMISSION_ID.test(permission)) {
      throw new SyncProtocolError(`permission ${index} is not a permission id`);
    }
    return permission;
  });
  if (typeof body.active !== 'boolean') {
    throw new SyncProtocolError('active is not true or false');
  }
  return {
    displayName: text(body.displayName, 'displayName', 100),
    role: oneOf<StaffMemberState['role']>(body.role, ROLES, 'role'),
    permissions,
    active: body.active,
  };
}

function parseReviewResolution(value: unknown): ReviewResolutionState {
  const body = record(value, 'a review resolution payload');
  const resolution = oneOf<ReviewResolutionState['resolution']>(body.resolution, ['accepted', 'rejected', 'corrected'], 'resolution');
  if (resolution !== 'accepted' && body.reason === undefined) {
    throw new SyncProtocolError('a rejected or corrected item has no reason');
  }
  if (typeof body.resolvedAt !== 'string' || !RESOLVED_AT.test(body.resolvedAt)) {
    throw new SyncProtocolError('resolvedAt is not a UTC timestamp');
  }
  return {
    kind: oneOf<ReviewResolutionState['kind']>(body.kind, ['quarantine', 'discrepancy'], 'kind'),
    resolution,
    operationType: text(body.operationType, 'operationType', 100),
    reason: body.reason === undefined ? null : text(body.reason, 'reason', 500),
    resolvedAt: body.resolvedAt,
  };
}

const CUSTOMER_PHONE = /^\+?[0-9]{7,15}$/;
const CUSTOMER_RFC = /^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/;

function nullableText(value: unknown, where: string, maxLength: number): string | null {
  return value === null ? null : text(value, where, maxLength);
}

function matching(value: unknown, pattern: RegExp, where: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new SyncProtocolError(`${where} does not have the expected shape`);
  }
  return value;
}

function bool(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') {
    throw new SyncProtocolError(`${where} is not true or false`);
  }
  return value;
}

function parseCustomer(value: unknown): CustomerState {
  const body = record(value, 'a customer payload');
  let fiscal: CustomerFiscal | null = null;
  if (body.fiscal !== null) {
    const typed = record(body.fiscal, 'fiscal');
    fiscal = {
      rfc: matching(typed.rfc, CUSTOMER_RFC, 'fiscal.rfc'),
      legalName: text(typed.legalName, 'fiscal.legalName', 300),
      taxRegime: matching(typed.taxRegime, /^[0-9]{3}$/, 'fiscal.taxRegime'),
      postalCode: matching(typed.postalCode, /^[0-9]{5}$/, 'fiscal.postalCode'),
      cfdiUse: matching(typed.cfdiUse, /^[A-Z]{1,2}[0-9]{2}$/, 'fiscal.cfdiUse'),
    };
  }
  if (typeof body.privacyAcceptedAt !== 'string' || !RESOLVED_AT.test(body.privacyAcceptedAt)) {
    throw new SyncProtocolError('privacyAcceptedAt is not a UTC timestamp');
  }
  return {
    name: text(body.name, 'name', 120),
    phone: body.phone === null ? null : matching(body.phone, CUSTOMER_PHONE, 'phone'),
    email: nullableText(body.email, 'email', 254),
    fiscal,
    notes: nullableText(body.notes, 'notes', 500),
    isActive: bool(body.isActive, 'isActive'),
    erased: bool(body.erased, 'erased'),
    privacyNoticeVersion: integer(body.privacyNoticeVersion, 'privacyNoticeVersion', 1, 1_000_000),
    privacyAcceptedAt: body.privacyAcceptedAt,
    revision: integer(body.revision, 'revision', 1, Number.MAX_SAFE_INTEGER),
    ...(body.creditLimitCents === undefined
      ? {}
      : { creditLimitCents: integer(body.creditLimitCents, 'creditLimitCents', 0, Number.MAX_SAFE_INTEGER) }),
  };
}

function parseSupplier(value: unknown): SupplierPullState {
  const body = record(value, 'supplier');
  if (typeof body.isActive !== 'boolean') {
    throw new SyncProtocolError('supplier isActive is not true or false');
  }
  return {
    name: text(body.name, 'supplier name', 100),
    contact: nullableText(body.contact, 'supplier contact', 500),
    notes: nullableText(body.notes, 'supplier notes', 500),
    isActive: body.isActive,
    paymentTermsDays: integer(body.paymentTermsDays, 'supplier paymentTermsDays', 0, 365),
    leadTimeDays: body.leadTimeDays === null ? null : integer(body.leadTimeDays, 'supplier leadTimeDays', 0, 365),
    revision: integer(body.revision, 'supplier revision', 1, Number.MAX_SAFE_INTEGER),
  };
}

function parseAccountEntry(value: unknown): AccountEntryState {
  const body = record(value, 'account entry');
  if (typeof body.customerId !== 'string' || !UUID_V7.test(body.customerId)) {
    throw new SyncProtocolError('account entry customerId is not a UUIDv7');
  }
  if (body.saleId !== null && (typeof body.saleId !== 'string' || !UUID_V7.test(body.saleId))) {
    throw new SyncProtocolError('account entry saleId is not a UUIDv7 nor null');
  }
  if (typeof body.occurredAt !== 'string' || Number.isNaN(Date.parse(body.occurredAt))) {
    throw new SyncProtocolError('account entry occurredAt is not a timestamp');
  }
  const kind = oneOf<AccountEntryState['kind']>(body.kind, ['charge', 'payment', 'refund'], 'account entry kind');
  const method = body.method === null ? null : oneOf<'cash' | 'transfer' | 'card_manual'>(body.method, ['cash', 'transfer', 'card_manual'], 'account entry method');
  if ((kind === 'payment') !== (method !== null)) {
    throw new SyncProtocolError('only a payment on account has a method');
  }
  return {
    customerId: body.customerId,
    kind,
    amountCents: integer(body.amountCents, 'account entry amountCents', 1, Number.MAX_SAFE_INTEGER),
    occurredAt: body.occurredAt,
    saleId: body.saleId,
    method,
  };
}

function nullableUuid(value: unknown, where: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw new SyncProtocolError(`${where} is not a UUIDv7 nor null`);
  }
  return value;
}

function nullableMoment(value: unknown, where: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new SyncProtocolError(`${where} is not a timestamp nor null`);
  }
  return value;
}

function parseLoyaltyEntry(value: unknown): LoyaltyEntryState {
  const body = record(value, 'loyalty entry');
  const customerId = nullableUuid(body.customerId, 'loyalty entry customerId');
  const occurredAt = nullableMoment(body.occurredAt, 'loyalty entry occurredAt');
  if (customerId === null || occurredAt === null) {
    throw new SyncProtocolError('a loyalty entry needs its customer and its moment');
  }
  const kind = oneOf<LoyaltyEntryState['kind']>(body.kind, ['earn', 'reverse', 'redeem', 'restore', 'expire'], 'loyalty entry kind');
  const points = integer(body.points, 'loyalty entry points', -1_000_000_000, 1_000_000_000);
  if (points === 0 || (points > 0) !== (kind === 'earn' || kind === 'restore')) {
    throw new SyncProtocolError('loyalty entry points do not have the sign of their kind');
  }
  return {
    customerId,
    kind,
    points,
    occurredAt,
    expiresAt: nullableMoment(body.expiresAt, 'loyalty entry expiresAt'),
    lotId: nullableUuid(body.lotId, 'loyalty entry lotId'),
    saleId: nullableUuid(body.saleId, 'loyalty entry saleId'),
    returnId: nullableUuid(body.returnId, 'loyalty entry returnId'),
    accountPaymentId: nullableUuid(body.accountPaymentId, 'loyalty entry accountPaymentId'),
    valueCents: body.valueCents === null || body.valueCents === undefined ? null : integer(body.valueCents, 'loyalty entry valueCents', 1, 100_000),
  };
}

function parsePromotionRuleState(value: unknown): PromotionRuleState {
  const body = record(value, 'promotion rule');
  if (Object.keys(body).length !== 2) {
    throw new SyncProtocolError('a promotion rule has only its revision and its definition');
  }
  return {
    revision: integer(body.revision, 'promotion rule revision', 1, Number.MAX_SAFE_INTEGER),
    definition: record(body.definition, 'promotion rule definition'),
  };
}

function parseChange(value: unknown, index: number): PullChange {
  const where = `change ${index}`;
  const body = record(value, where);
  const seq = integer(body.seq, `${where} seq`, 1, Number.MAX_SAFE_INTEGER);
  const entityType = oneOf<PullChange['entityType']>(
    body.entityType,
    ['product', 'staff_member', 'review_resolution', 'customer', 'supplier', 'account_entry', 'loyalty_entry', 'promotion_rule'],
    `${where} entityType`,
  );
  if (typeof body.entityId !== 'string' || !UUID_V7.test(body.entityId)) {
    throw new SyncProtocolError(`${where} has an entityId that is not a UUIDv7`);
  }
  if (body.schemaVersion !== 1) {
    throw new SyncProtocolError(`${where} has a schemaVersion this register does not know`);
  }
  if (typeof body.deleted !== 'boolean') {
    throw new SyncProtocolError(`${where} has no deleted flag`);
  }
  const entityId = body.entityId;
  if (body.deleted) {
    if ('payload' in body) {
      throw new SyncProtocolError(`${where} is a deletion and still has a payload`);
    }
    return { seq, entityType, entityId, deleted: true };
  }
  if (entityType === 'product') {
    return { seq, entityType, entityId, deleted: false, payload: parseProduct(body.payload) };
  }
  if (entityType === 'customer') {
    return { seq, entityType, entityId, deleted: false, payload: parseCustomer(body.payload) };
  }
  if (entityType === 'supplier') {
    return { seq, entityType, entityId, deleted: false, payload: parseSupplier(body.payload) };
  }
  if (entityType === 'account_entry') {
    return { seq, entityType, entityId, deleted: false, payload: parseAccountEntry(body.payload) };
  }
  if (entityType === 'loyalty_entry') {
    return { seq, entityType, entityId, deleted: false, payload: parseLoyaltyEntry(body.payload) };
  }
  if (entityType === 'promotion_rule') {
    return { seq, entityType, entityId, deleted: false, payload: parsePromotionRuleState(body.payload) };
  }
  return entityType === 'staff_member'
    ? { seq, entityType, entityId, deleted: false, payload: parseStaffMember(body.payload) }
    : { seq, entityType, entityId, deleted: false, payload: parseReviewResolution(body.payload) };
}

/**
 * Checks a page from the core against the pull contract before the register applies any of it. A page that is misread
 * would write wrong prices, so one bad change makes the whole page unusable, and an unknown kind of entity does too:
 * skipping it would lose it for good once the cursor moves past it.
 *
 * @param body the parsed JSON of the answer
 * @returns the same page, now typed
 * @throws SyncProtocolError if the shape, a value, or the order of the changes is wrong
 */
export function parsePullResponse(body: unknown): PullPage {
  const page = record(body, 'the answer');
  if (!Array.isArray(page.changes) || page.changes.length > MAX_PULL_PAGE_SIZE) {
    throw new SyncProtocolError(`it has no list of at most ${MAX_PULL_PAGE_SIZE} changes`);
  }
  if (typeof page.nextCursor !== 'string' || !CURSOR_PATTERN.test(page.nextCursor)) {
    throw new SyncProtocolError('its nextCursor is not a cursor');
  }
  if (typeof page.hasMore !== 'boolean') {
    throw new SyncProtocolError('it does not say whether there is more');
  }
  const changes = page.changes.map(parseChange);
  changes.forEach((change, index) => {
    if (index > 0 && change.seq <= changes[index - 1]!.seq) {
      throw new SyncProtocolError('its changes are not in ascending order');
    }
  });
  const last = changes.at(-1);
  if (last !== undefined && page.nextCursor !== String(last.seq)) {
    throw new SyncProtocolError('its nextCursor is not the number of its last change');
  }
  return { changes, nextCursor: page.nextCursor, hasMore: page.hasMore };
}

/**
 * Tells whether one cursor is behind another, comparing them as numbers without ever losing digits.
 *
 * @param cursor a cursor
 * @param other another cursor
 * @returns true if `cursor` is strictly lower
 */
export function isCursorBehind(cursor: string, other: string): boolean {
  return BigInt(cursor) < BigInt(other);
}
