import { parsePromotionRule, PromotionError, type PromotionRuleDefinition, type PromotionTarget } from '@pos-saas/promotions';
import { parseDecimalInput } from '../catalog/decimal-text';
import type { UnitCode } from '../catalog/types';
import { ACTION_KINDS, actionKindOf } from './action-kinds';
import { messageForCode, type RuleErrors } from './messages';

/** A product the owner picked, with what the preview needs. */
export interface PickedProduct {
  id: string;
  name: string;
  /** Price per base unit with VAT, 4 decimals, as the core sends it. */
  unitPrice: string;
  unit: UnitCode;
}

/** What a target can be. */
export type TargetKind = PromotionTarget['kind'];

/** Everything the form holds, as text, so nothing is rounded while the owner types. */
export interface RuleFormValues {
  name: string;
  active: boolean;
  /** Applies only to a sale whose coupon unlocks it (F3-15, ADR 0153); it is then saved as schema version 3. */
  couponOnly: boolean;
  priority: string;
  /** `YYYY-MM-DD` or empty. */
  validFrom: string;
  validUntil: string;
  targetKind: TargetKind;
  products: PickedProduct[];
  /** Category codes or brands, one per line or separated by commas. */
  codes: string;
  /** In base units, up to 3 decimals; empty means no minimum. */
  minQuantity: string;
  actionType: string;
  /** The inputs of every action kind, so switching kinds keeps what was typed. */
  actionValues: Record<string, string>;
}

/** The values of a new rule. */
export const EMPTY_RULE_FORM: RuleFormValues = {
  name: '',
  active: true,
  couponOnly: false,
  priority: '0',
  validFrom: '',
  validUntil: '',
  targetKind: 'products',
  products: [],
  codes: '',
  minQuantity: '',
  actionType: ACTION_KINDS[0]!.type,
  actionValues: {},
};

/** Splits the codes the owner typed, dropping blanks and the spaces around each one. */
export function splitCodes(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((code) => code.trim())
    .filter((code) => code.length > 0);
}

function buildTarget(values: RuleFormValues): PromotionTarget {
  if (values.targetKind === 'products') {
    return { kind: 'products', productIds: values.products.map((product) => product.id) };
  }
  if (values.targetKind === 'categories') {
    return { kind: 'categories', categoryCodes: splitCodes(values.codes) };
  }
  return { kind: 'brands', brands: splitCodes(values.codes) };
}

/** Checks the fields one by one, so every mistake shows at once and next to its field. */
function fieldErrors(values: RuleFormValues): RuleErrors {
  const errors: RuleErrors = {};
  if (values.name.trim().length === 0) {
    errors.name = 'Escribe un nombre que reconozcas, como «Martillos al 15%».';
  } else if (values.name.trim().length > 120) {
    errors.name = 'El nombre puede tener hasta 120 letras.';
  }
  if (!/^\d{1,4}$/.test(values.priority.trim()) || Number(values.priority.trim()) > 1000) {
    errors.priority = 'La prioridad es un número entero del 0 al 1000.';
  }
  if (values.validFrom && values.validUntil && values.validUntil < values.validFrom) {
    errors.validity = 'El último día no puede ser antes del primero.';
  }
  if (values.targetKind === 'products' && values.products.length === 0) {
    errors.target = 'Busca y agrega al menos un producto.';
  } else if (values.targetKind !== 'products' && splitCodes(values.codes).length === 0) {
    errors.target = values.targetKind === 'categories' ? 'Escribe al menos una categoría.' : 'Escribe al menos una marca.';
  } else if (values.targetKind !== 'products' && new Set(splitCodes(values.codes)).size !== splitCodes(values.codes).length) {
    errors.target = 'Hay un nombre repetido en la lista.';
  }
  if (values.minQuantity.trim() && parseDecimalInput(values.minQuantity, 3) === null) {
    errors.minQuantity = 'Escribe la cantidad mínima con hasta 3 decimales, o déjala vacía.';
  }
  const kind = actionKindOf(values.actionType);
  if (!kind) {
    errors.action = 'Elige qué hace la promoción.';
  } else {
    const parsed = kind.toAction(values.actionValues);
    if (!parsed.ok) {
      errors.action = parsed.message;
    }
  }
  return errors;
}

/**
 * Turns the form into a definition, checked by the same parser the register and the core use: schema version 1, or 3
 * when it applies only with a coupon, so a register that predates coupons skips it instead of applying it to everyone.
 * Version 3 has the shape of version 2, whose fields are those of version 1, plus `couponOnly`.
 *
 * @param values - What the form holds.
 * @returns The definition, or the problems by field in Spanish.
 */
export function buildDefinition(values: RuleFormValues): { ok: true; definition: PromotionRuleDefinition } | { ok: false; errors: RuleErrors } {
  const errors = fieldErrors(values);
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const action = actionKindOf(values.actionType)!.toAction(values.actionValues);
  if (!action.ok) {
    return { ok: false, errors: { action: action.message } };
  }
  const minQuantity = parseDecimalInput(values.minQuantity.trim() || '0', 3) ?? '0.000';
  const candidate = {
    schemaVersion: values.couponOnly ? 3 : 1,
    name: values.name.trim(),
    active: values.active,
    priority: Number(values.priority.trim()),
    stackable: false,
    validFrom: values.validFrom || null,
    validUntil: values.validUntil || null,
    target: buildTarget(values),
    condition: { minQuantityMilli: Number(minQuantity.replace('.', '')) },
    action: action.action,
    ...(values.couponOnly ? { couponOnly: true } : {}),
  };
  try {
    return { ok: true, definition: parsePromotionRule(candidate) };
  } catch (error) {
    if (error instanceof PromotionError) {
      const { field, message } = messageForCode(error.code);
      return { ok: false, errors: { [field]: message } };
    }
    throw error;
  }
}

/** Writes thousandths of a unit for an input without trailing zeros: 2500 is «2.5», 0 is empty. */
function milliForInput(milli: number): string {
  if (milli === 0) {
    return '';
  }
  const fraction = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${Math.trunc(milli / 1000)}.${fraction}` : String(Math.trunc(milli / 1000));
}

/**
 * Fills the form with a saved rule.
 *
 * @param definition - The rule, already parsed.
 * @param products - The products of a product target, as the catalog has them now. A product that was removed from
 *   the catalog is missing here and drops out of the rule when the owner saves.
 */
export function valuesFromDefinition(definition: PromotionRuleDefinition, products: PickedProduct[]): RuleFormValues {
  const { target } = definition;
  const kind = actionKindOf(definition.action.type);
  return {
    name: definition.name,
    active: definition.active,
    couponOnly: definition.couponOnly === true,
    priority: String(definition.priority),
    validFrom: definition.validFrom ?? '',
    validUntil: definition.validUntil ?? '',
    targetKind: target.kind,
    products: target.kind === 'products' ? products : [],
    codes: target.kind === 'categories' ? target.categoryCodes.join('\n') : target.kind === 'brands' ? target.brands.join('\n') : '',
    minQuantity: milliForInput(definition.condition.minQuantityMilli),
    actionType: definition.action.type,
    actionValues: kind ? kind.toValues(definition.action) : {},
  };
}
