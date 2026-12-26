import { formatCents } from '@pos-saas/money';
import { CouponError, normalizeCouponCode, parseCoupon, type CouponDefinition } from '@pos-saas/promotions';
import type { CoreResult } from '../catalog/core-api';
import { parseDecimalInput } from '../catalog/decimal-text';
import { formatBp, percentToBp } from './action-kinds';
import type { StoredCoupon } from './coupons-api';
import { describeValidity, statusOf, type RuleStatus } from './rule-status';

/** The part of the coupon form a problem belongs to. */
export type CouponField = 'code' | 'name' | 'usage' | 'validity' | 'limits' | 'benefit' | 'form';

/** Problems of the coupon form, by field. */
export type CouponErrors = Partial<Record<CouponField, string>>;

/** What a coupon gives, as the form chooses it. */
export type BenefitKind = 'percent_off' | 'amount_off' | 'rule';

/** Everything the coupon form holds, as text, so nothing is rounded while the owner types. */
export interface CouponFormValues {
  code: string;
  name: string;
  active: boolean;
  usage: 'single_use' | 'multi_use';
  /** `YYYY-MM-DD` or empty. */
  validFrom: string;
  validUntil: string;
  /** Whole numbers; empty means no limit. Ignored for a coupon of one use. */
  maxRedemptions: string;
  maxPerBuyer: string;
  benefitKind: BenefitKind;
  /** Up to 2 decimals, «10» is 10%. */
  percent: string;
  /** Pesos with up to 2 decimals. */
  amount: string;
  /** Pesos the sale must reach; empty means no minimum. */
  minOrder: string;
  /** The promotion marked «Solo con cupón» that the coupon unlocks. */
  ruleId: string;
}

/** The values of a new coupon. */
export const EMPTY_COUPON_FORM: CouponFormValues = {
  code: '',
  name: '',
  active: true,
  usage: 'single_use',
  validFrom: '',
  validUntil: '',
  maxRedemptions: '',
  maxPerBuyer: '',
  benefitKind: 'percent_off',
  percent: '',
  amount: '',
  minOrder: '',
  ruleId: '',
};

/** The field and the Spanish sentence of each code of ADR 0153, plus the codes of the endpoint. */
const COUPON_MESSAGES: Record<string, { field: CouponField; message: string }> = {
  invalid_coupon: { field: 'form', message: 'El cupón está incompleto. Revisa todos los campos.' },
  unsupported_version: { field: 'form', message: 'Este cupón usa un tipo que el sistema central no conoce todavía.' },
  invalid_code: { field: 'code', message: 'El código tiene de 3 a 24 letras sin acentos, números o guiones, y empieza con letra o número.' },
  invalid_name: { field: 'name', message: 'Escribe un nombre de 1 a 120 letras.' },
  invalid_usage: { field: 'usage', message: 'Elige si es de un solo uso o de varios usos.' },
  invalid_validity: { field: 'validity', message: 'Revisa las fechas: el último día no puede ser antes del primero.' },
  invalid_limit: { field: 'limits', message: 'Los límites son números enteros desde 1, o vacíos para no tener límite; un cupón de un solo uso no lleva límites.' },
  invalid_benefit: { field: 'benefit', message: 'Revisa el beneficio: el descuento está fuera de lo permitido.' },
  coupon_rule_not_coupon_only: { field: 'benefit', message: 'Esa promoción ya no está marcada «Solo con cupón». Elige otra.' },
  invalid_id: { field: 'form', message: 'Recarga la página y vuelve a intentarlo.' },
  missing_revision: { field: 'form', message: 'Recarga la página y vuelve a intentarlo.' },
  coupon_code_taken: { field: 'code', message: 'Ya tienes otro cupón con ese código. Elige uno distinto.' },
  coupon_code_immutable: { field: 'code', message: 'El código de un cupón no cambia. Crea otro cupón si necesitas otro código.' },
  coupon_conflict: { field: 'form', message: 'Alguien cambió este cupón mientras lo veías. Recarga la página para ver cómo quedó.' },
  coupon_not_found: { field: 'form', message: 'Este cupón ya no existe; quizá alguien lo archivó.' },
};

/**
 * Turns a coupon error code into the field and the sentence the owner reads.
 *
 * @param code - A code of `CouponError` or of the answer of the core.
 * @returns Where to show the problem and what to say.
 */
export function couponMessageForCode(code: string): { field: CouponField; message: string } {
  return COUPON_MESSAGES[code] ?? { field: 'form', message: 'El sistema central no aceptó el cupón.' };
}

/**
 * Turns a failed call to `/coupons` into errors of the form.
 *
 * @param result - The failed call.
 */
export function couponFailureErrors(result: Extract<CoreResult<unknown>, { ok: false }>): CouponErrors {
  const code = typeof result.problem.code === 'string' ? result.problem.code : null;
  if (code !== null && (result.status === 422 || result.status === 409 || result.status === 404)) {
    const { field, message } = couponMessageForCode(code);
    return { [field]: message };
  }
  if (result.status === 403) {
    return { form: 'Solo el dueño puede manejar cupones.' };
  }
  if (result.status === 0 || result.status >= 500) {
    return { form: 'El sistema central no responde. Intenta de nuevo en un momento; no se guardó nada.' };
  }
  return { form: 'El sistema central no aceptó el cupón.' };
}

/** Reads pesos with up to 2 decimals into cents; empty is 0. */
function pesosToCents(text: string): number | null {
  if (text.trim() === '') {
    return 0;
  }
  const fixed = parseDecimalInput(text, 2);
  return fixed === null ? null : Number(fixed.replace('.', ''));
}

/** Reads a whole limit; empty is no limit. */
function limitOf(text: string): number | null | undefined {
  if (text.trim() === '') {
    return null;
  }
  return /^\d{1,7}$/.test(text.trim()) && Number(text.trim()) >= 1 ? Number(text.trim()) : undefined;
}

/**
 * Turns the form into a coupon definition, checked by the same parser the register and the core use.
 *
 * @param values - What the form holds.
 * @returns The definition, or the problems by field in Spanish.
 */
export function buildCouponDefinition(values: CouponFormValues): { ok: true; definition: CouponDefinition } | { ok: false; errors: CouponErrors } {
  const errors: CouponErrors = {};
  const multiUse = values.usage === 'multi_use';
  const maxRedemptions = multiUse ? limitOf(values.maxRedemptions) : null;
  const maxPerBuyer = multiUse ? limitOf(values.maxPerBuyer) : null;
  if (maxRedemptions === undefined || maxPerBuyer === undefined) {
    errors.limits = 'Los límites son números enteros desde 1, o vacíos para no tener límite.';
  }
  let benefit: unknown;
  if (values.benefitKind === 'rule') {
    if (values.ruleId === '') {
      errors.benefit = 'Elige la promoción «Solo con cupón» que desbloquea.';
    }
    benefit = { kind: 'rule', ruleId: values.ruleId };
  } else {
    const minOrderCents = pesosToCents(values.minOrder);
    if (minOrderCents === null) {
      errors.benefit = 'Escribe la compra mínima en pesos con hasta 2 decimales, o déjala vacía.';
    }
    if (values.benefitKind === 'percent_off') {
      const percentBp = percentToBp(values.percent);
      if (percentBp === null || percentBp < 1 || percentBp > 10_000) {
        errors.benefit = 'El descuento es del 0.01% al 100%, con hasta 2 decimales.';
      }
      benefit = { kind: 'percent_off', percentBp, minOrderCents };
    } else {
      const amountCents = pesosToCents(values.amount);
      if (amountCents === null || amountCents < 1) {
        errors.benefit = 'Escribe cuánto descuenta, en pesos, con hasta 2 decimales.';
      }
      benefit = { kind: 'amount_off', amountCents, minOrderCents };
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const candidate = {
    schemaVersion: 1,
    code: normalizeCouponCode(values.code),
    name: values.name.trim(),
    active: values.active,
    usage: values.usage,
    validFrom: values.validFrom || null,
    validUntil: values.validUntil || null,
    maxRedemptions,
    maxPerBuyer,
    benefit,
  };
  try {
    return { ok: true, definition: parseCoupon(candidate) };
  } catch (error) {
    if (error instanceof CouponError) {
      const { field, message } = couponMessageForCode(error.code);
      return { ok: false, errors: { [field]: message } };
    }
    throw error;
  }
}

/**
 * Says what a coupon gives, in a few words.
 *
 * @param coupon - The coupon.
 * @param ruleName - The name of the promotion it unlocks, when it unlocks one.
 */
export function describeBenefit(coupon: CouponDefinition, ruleName: string | null): string {
  const { benefit } = coupon;
  if (benefit.kind === 'rule') {
    return `Desbloquea «${ruleName ?? 'una promoción archivada'}»`;
  }
  const minimum = benefit.minOrderCents > 0 ? ` en compras desde ${formatCents(benefit.minOrderCents)}` : '';
  return benefit.kind === 'percent_off' ? `${formatBp(benefit.percentBp)}% de descuento${minimum}` : `${formatCents(benefit.amountCents)} de descuento${minimum}`;
}

/** Says how many times a coupon may be used. */
export function describeUsage(coupon: CouponDefinition): string {
  if (coupon.usage === 'single_use') {
    return 'Un solo uso · requiere internet';
  }
  const limits = [
    coupon.maxRedemptions === null ? null : `hasta ${coupon.maxRedemptions} usos`,
    coupon.maxPerBuyer === null ? null : `${coupon.maxPerBuyer} por cliente`,
  ].filter((part) => part !== null);
  return limits.length === 0 ? 'Varios usos sin límite · sirve sin internet' : `Varios usos · ${limits.join(', ')}`;
}

/** One coupon as the list shows it. */
export interface CouponRow {
  id: string;
  revision: number;
  code: string;
  name: string;
  status: RuleStatus;
  /** `null` when this panel cannot read it (a schema version it does not know). */
  definition: CouponDefinition | null;
  benefit: string;
  usage: string;
  validity: string;
  redeemed: number;
  held: number;
}

/**
 * Prepares a coupon for the list.
 *
 * @param coupon - The coupon as the core lists it.
 * @param today - The business day.
 * @param ruleNames - The names of the promotions, by id, for a coupon that unlocks one.
 */
export function toCouponRow(coupon: StoredCoupon, today: string, ruleNames: ReadonlyMap<string, string>): CouponRow {
  const raw = (coupon.definition ?? {}) as Record<string, unknown>;
  const status = statusOf({ active: raw.active, validFrom: raw.validFrom, validUntil: raw.validUntil }, today);
  let definition: CouponDefinition | null;
  try {
    definition = parseCoupon(coupon.definition);
  } catch {
    definition = null;
  }
  const common = { id: coupon.id, revision: coupon.revision, status, redeemed: coupon.redeemed, held: coupon.held };
  if (definition === null) {
    return {
      ...common,
      code: typeof raw.code === 'string' ? raw.code : '—',
      name: typeof raw.name === 'string' ? raw.name : 'Cupón sin nombre',
      definition: null,
      benefit: 'Un tipo que este panel aún no edita',
      usage: '—',
      validity: '—',
    };
  }
  const ruleName = definition.benefit.kind === 'rule' ? (ruleNames.get(definition.benefit.ruleId) ?? null) : null;
  return {
    ...common,
    code: definition.code,
    name: definition.name,
    definition,
    benefit: describeBenefit(definition, ruleName),
    usage: describeUsage(definition),
    validity: describeValidity(definition.validFrom, definition.validUntil),
  };
}
