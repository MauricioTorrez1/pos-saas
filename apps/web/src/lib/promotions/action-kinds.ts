import { formatUnitPriceE4 } from '@pos-saas/money';
import type { PromotionAction } from '@pos-saas/promotions';
import { parseDecimalInput } from '../catalog/decimal-text';

/** One input of an action, such as the percentage of a discount. */
export interface ActionField {
  key: string;
  label: string;
  hint: string;
  /** What goes before or after the number on screen. */
  affix: '$' | '%';
}

/** What reading the inputs of an action gives: the action, or the sentence for the owner. */
export type ActionParse = { ok: true; action: PromotionAction } | { ok: false; message: string };

/**
 * One kind of action the form can edit. Version 2 of the schema (3x2, combos, volume) adds entries here, each with
 * its own inputs, without touching the rest of the form.
 */
export interface ActionKind {
  type: PromotionAction['type'];
  label: string;
  /** One line under the choice. */
  summary: string;
  fields: readonly ActionField[];
  toAction(values: Readonly<Record<string, string>>): ActionParse;
  toValues(action: PromotionAction): Record<string, string>;
  /** The action in a few words, for the list: «15% de descuento». */
  describe(action: PromotionAction): string;
}

const MAX_PESOS_E4 = 1_000_000_000_000;

/** Reads pesos with up to 4 decimals into ten-thousandths of a peso, by moving the point in the text: no float. */
export function pesosToE4(text: string): number | null {
  const fixed = parseDecimalInput(text, 4);
  return fixed === null ? null : Number(fixed.replace('.', ''));
}

/** Reads a percentage with up to 2 decimals into basis points: «12.5» is 1250. */
export function percentToBp(text: string): number | null {
  const fixed = parseDecimalInput(text.replace(/\s*%\s*$/, ''), 2);
  return fixed === null ? null : Number(fixed.replace('.', ''));
}

/** Writes basis points as a percentage without trailing zeros: 1250 is «12.5». */
export function formatBp(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const fraction = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** Writes ten-thousandths of a peso for an input, keeping two decimals at least: 125000 is «12.50», 123450 «12.345». */
function e4ForInput(e4: number): string {
  let fraction = String(e4 % 10_000).padStart(4, '0');
  while (fraction.length > 2 && fraction.endsWith('0')) {
    fraction = fraction.slice(0, -1);
  }
  return `${Math.trunc(e4 / 10_000)}.${fraction}`;
}

/** Writes ten-thousandths of a peso for people: 125000 is «$12.50», 123450 is «$12.345». */
export function formatPesosE4(e4: number): string {
  return formatUnitPriceE4(e4);
}

const percentOff: ActionKind = {
  type: 'percent_off',
  label: 'Porcentaje de descuento',
  summary: 'Por ejemplo, 15% menos en cada pieza.',
  fields: [{ key: 'percent', label: 'Descuento', hint: 'Del 0.01 al 100, con hasta 2 decimales.', affix: '%' }],
  toAction(values) {
    const bp = percentToBp(values.percent ?? '');
    if (bp === null || bp < 1 || bp > 10_000) {
      return { ok: false, message: 'Escribe un porcentaje del 0.01 al 100, con hasta 2 decimales.' };
    }
    return { ok: true, action: { type: 'percent_off', percentBp: bp } };
  },
  toValues: (action): Record<string, string> => (action.type === 'percent_off' ? { percent: formatBp(action.percentBp) } : {}),
  describe: (action) => (action.type === 'percent_off' ? `${formatBp(action.percentBp)}% de descuento` : ''),
};

const amountOff: ActionKind = {
  type: 'amount_off',
  label: 'Pesos menos por unidad',
  summary: 'Por ejemplo, $5 menos por pieza o por metro.',
  fields: [{ key: 'amount', label: 'Descuento por unidad', hint: 'En pesos, con hasta 4 decimales.', affix: '$' }],
  toAction(values) {
    const e4 = pesosToE4(values.amount ?? '');
    if (e4 === null || e4 < 1 || e4 > MAX_PESOS_E4) {
      return { ok: false, message: 'Escribe cuántos pesos menos por unidad, mayor que cero y con hasta 4 decimales.' };
    }
    return { ok: true, action: { type: 'amount_off', amountPerUnitE4: e4 } };
  },
  toValues: (action): Record<string, string> => (action.type === 'amount_off' ? { amount: e4ForInput(action.amountPerUnitE4) } : {}),
  describe: (action) => (action.type === 'amount_off' ? `${formatPesosE4(action.amountPerUnitE4)} menos por unidad` : ''),
};

const priceOverride: ActionKind = {
  type: 'price_override',
  label: 'Precio especial',
  summary: 'El producto se cobra a este precio mientras dure la promoción.',
  fields: [{ key: 'price', label: 'Precio especial con IVA', hint: 'En pesos por unidad, con hasta 4 decimales.', affix: '$' }],
  toAction(values) {
    const e4 = pesosToE4(values.price ?? '');
    if (e4 === null || e4 > MAX_PESOS_E4) {
      return { ok: false, message: 'Escribe el precio especial en pesos, con hasta 4 decimales.' };
    }
    return { ok: true, action: { type: 'price_override', unitPriceE4: e4 } };
  },
  toValues: (action): Record<string, string> => (action.type === 'price_override' ? { price: e4ForInput(action.unitPriceE4) } : {}),
  describe: (action) => (action.type === 'price_override' ? `Precio especial de ${formatPesosE4(action.unitPriceE4)}` : ''),
};

/** The actions of schema version 1, in the order the form offers them. */
export const ACTION_KINDS: readonly ActionKind[] = [percentOff, amountOff, priceOverride];

/**
 * Finds the kind of an action type.
 *
 * @param type - An action type, such as `percent_off`.
 * @returns The kind, or `undefined` for a type this panel does not edit yet.
 */
export function actionKindOf(type: string): ActionKind | undefined {
  return ACTION_KINDS.find((kind) => kind.type === type);
}
