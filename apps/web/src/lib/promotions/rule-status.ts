import { businessDateOf, parsePromotionRule, type PromotionAction, type PromotionRuleDefinition } from '@pos-saas/promotions';
import { actionKindOf, formatBp, formatPesosE4 } from './action-kinds';
import { formatCents } from '@pos-saas/money';
import type { StoredRule } from './promotions-api';

/** The time zone of the business: it decides which day a rule starts and ends (ADR 0141). */
export const BUSINESS_TIME_ZONE = 'America/Mexico_City';

/** Where a rule stands today. */
export type RuleStatus = 'active' | 'scheduled' | 'expired' | 'paused';

/** The statuses in the order of the filters, with their Spanish names. */
export const RULE_STATUSES: readonly { status: RuleStatus; label: string; pill: string }[] = [
  { status: 'active', label: 'Activa', pill: 'pill pill--ok' },
  { status: 'scheduled', label: 'Programada', pill: 'pill pill--warn' },
  { status: 'paused', label: 'Pausada', pill: 'pill' },
  { status: 'expired', label: 'Vencida', pill: 'pill pill--danger' },
];

/** Writes thousandths of a unit without trailing zeros: 2500 is «2.5». */
function units(milli: number): string {
  const fraction = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${Math.trunc(milli / 1000)}.${fraction}` : String(Math.trunc(milli / 1000));
}

/**
 * Describes any action of schema versions 1 and 2 (ADR 0144). The form edits only the version 1 kinds; the others
 * are described so the owner recognizes them in the list.
 */
export function describeAction(action: PromotionAction): string {
  switch (action.type) {
    case 'volume_price':
      return `Precio por volumen desde ${formatPesosE4(Math.min(...action.tiers.map((tier) => tier.unitPriceE4)))}`;
    case 'buy_x_pay_y':
      return `Lleva ${units(action.buyQuantity)}, paga ${units(action.payQuantity)}`;
    case 'bundle_price':
      return `Combo de ${plural(action.items.length, 'producto', 'productos')} a ${formatCents(action.bundlePriceCents)}`;
    case 'order_percent_off':
      return `${formatBp(action.percentBp)}% sobre la venta desde ${formatCents(action.minOrderCents)}`;
    case 'order_amount_off':
      return `${formatCents(action.amountCents)} menos sobre la venta desde ${formatCents(action.minOrderCents)}`;
    default:
      return actionKindOf(action.type)?.describe(action) ?? action.type;
  }
}

/**
 * Tells whether the form can edit a rule without losing anything: version 1 fields only (no stacking, no whole-sale
 * target) and an action the form knows. Anything else is listed read-only.
 */
export function isEditable(definition: PromotionRuleDefinition): boolean {
  return !definition.stackable && definition.target.kind !== 'all' && actionKindOf(definition.action.type) !== undefined;
}

/** A rule ready for the list. */
export interface RuleRow {
  id: string;
  revision: number;
  name: string;
  status: RuleStatus;
  /** The parsed rule, or `null` when this panel cannot read it (a schema version it does not know). */
  definition: PromotionRuleDefinition | null;
  /** Whether the form can edit, pause and resume it. */
  editable: boolean;
  /** What it does, in a few words. */
  action: string;
  /** Whether it applies only with a coupon that unlocks it (F3-15). */
  couponOnly: boolean;
  /** To what it applies. */
  target: string;
  /** When it applies. */
  validity: string;
  priority: number | null;
}

/** Today's business day: `YYYY-MM-DD` in the time zone of the business. */
export function businessToday(now: Date = new Date()): string {
  return businessDateOf(now.toISOString(), BUSINESS_TIME_ZONE);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Where a rule stands on a business day. Expired wins over paused, so a finished promotion never looks like it could
 * be resumed; then paused, then scheduled.
 *
 * @param fields - `active`, `validFrom` and `validUntil` of the definition.
 * @param today - The business day, `YYYY-MM-DD`.
 */
export function statusOf(fields: { active: unknown; validFrom: unknown; validUntil: unknown }, today: string): RuleStatus {
  const validFrom = text(fields.validFrom);
  const validUntil = text(fields.validUntil);
  if (validUntil !== null && validUntil < today) {
    return 'expired';
  }
  if (fields.active !== true) {
    return 'paused';
  }
  return validFrom !== null && validFrom > today ? 'scheduled' : 'active';
}

/** Writes `2027-05-31` as «31 may 2027». */
export function formatDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const names = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${date} ${names[month - 1] ?? ''} ${year}`;
}

/** Describes the validity: «Del 1 jun 2027 al 30 jun 2027», «Desde…», «Hasta…» or «Sin fecha de fin». */
export function describeValidity(validFrom: string | null, validUntil: string | null): string {
  if (validFrom && validUntil) {
    return validFrom === validUntil ? `Solo el ${formatDay(validFrom)}` : `Del ${formatDay(validFrom)} al ${formatDay(validUntil)}`;
  }
  if (validFrom) {
    return `Desde el ${formatDay(validFrom)}, sin fecha de fin`;
  }
  return validUntil ? `Hasta el ${formatDay(validUntil)}` : 'Sin fecha de fin';
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Describes the target: «3 productos», «Categoría: pinturas», «Marcas: Truper, Pretul». */
export function describeTarget(definition: PromotionRuleDefinition): string {
  const { target } = definition;
  if (target.kind === 'products') {
    return plural(target.productIds.length, 'producto', 'productos');
  }
  if (target.kind === 'all') {
    return 'Toda la venta';
  }
  const list = target.kind === 'categories' ? target.categoryCodes : target.brands;
  const label = target.kind === 'categories' ? (list.length === 1 ? 'Categoría' : 'Categorías') : list.length === 1 ? 'Marca' : 'Marcas';
  return `${label}: ${list.join(', ')}`;
}

/**
 * Prepares one stored rule for the list. A definition this panel cannot read still shows, by its name and dates, so
 * the owner can archive it.
 *
 * @param rule - The rule as the core lists it.
 * @param today - The business day.
 */
export function toRow(rule: StoredRule, today: string): RuleRow {
  const raw = (rule.definition ?? {}) as Record<string, unknown>;
  let definition: PromotionRuleDefinition | null = null;
  try {
    definition = parsePromotionRule(rule.definition);
  } catch {
    definition = null;
  }
  const status = statusOf({ active: raw.active, validFrom: raw.validFrom, validUntil: raw.validUntil }, today);
  if (definition === null) {
    return {
      id: rule.id,
      revision: rule.revision,
      name: text(raw.name) ?? 'Promoción sin nombre',
      status,
      definition: null,
      editable: false,
      action: 'Un tipo que este panel aún no edita',
      couponOnly: raw.couponOnly === true,
      target: '—',
      validity: describeValidity(text(raw.validFrom), text(raw.validUntil)),
      priority: typeof raw.priority === 'number' ? raw.priority : null,
    };
  }
  return {
    id: rule.id,
    revision: rule.revision,
    name: definition.name,
    status,
    definition,
    editable: isEditable(definition),
    action: describeAction(definition.action),
    couponOnly: definition.couponOnly === true,
    target: describeTarget(definition),
    validity: describeValidity(definition.validFrom, definition.validUntil),
    priority: definition.priority,
  };
}

const STATUS_ORDER: Record<RuleStatus, number> = { active: 0, scheduled: 1, paused: 2, expired: 3 };

/**
 * Orders the rules for the list: active first, then scheduled, paused and expired; within each, the higher priority
 * first (the one that wins at the register), then by name.
 */
export function sortRows(rows: readonly RuleRow[]): RuleRow[] {
  return [...rows].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      (b.priority ?? -1) - (a.priority ?? -1) ||
      a.name.localeCompare(b.name, 'es'),
  );
}

/**
 * Reads the status filter of the URL.
 *
 * @param raw - `?status=`.
 * @returns The status, or `null` for all.
 */
export function parseStatusFilter(raw: string | string[] | undefined): RuleStatus | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return RULE_STATUSES.find((entry) => entry.status === value)?.status ?? null;
}

/**
 * The name of a stored definition, even one this panel cannot parse, for the preview's «gana otra promoción».
 *
 * @param definition - The definition as the core lists it.
 */
export function nameOf(definition: unknown): string {
  const name = (definition as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name.length > 0 ? name : 'otra promoción';
}
