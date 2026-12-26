import { MoneyError, parseUnitPriceE4, quantityOf } from '@pos-saas/money';
import { evaluatePromotions, PromotionError, type PromotionRuleDefinition, type StoredPromotionRule } from '@pos-saas/promotions';
import type { PickedProduct } from './rule-form';
import { BUSINESS_TIME_ZONE } from './rule-status';

/** The id the draft rule takes in the preview; it never reaches the core. */
const DRAFT_ID = 'draft';

/** What the preview shows for the sample product. */
export type RulePreview =
  | {
      kind: 'ok';
      /** Thousandths of the base unit the preview sells: the minimum quantity, or one unit. */
      quantityMilli: number;
      baseCents: number;
      discountCents: number;
      amountCents: number;
      /** The business day the preview evaluates: today, or the first day of a scheduled rule. */
      day: string;
      /** The other rule that wins over this one at the register, when there is one. */
      beatenBy: string | null;
    }
  | { kind: 'problem'; message: string };

/** What the preview needs about the rule and the moment. */
export interface PreviewInput {
  definition: PromotionRuleDefinition;
  sample: PickedProduct;
  /** Today's business day. */
  today: string;
  /** The other rules of the business, to tell the owner when one of them would win instead. */
  others: readonly { id: string; name: string; definition: unknown }[];
}

/**
 * Prices the sample product with the draft rule, using the same evaluator as the register (ADR 0141, ADR 0145). The
 * draft is evaluated as active and on a day it applies, so the owner sees what it will do; a paused or scheduled rule
 * says so beside the figures.
 *
 * @param input - The draft, the sample product, the day and the other rules.
 * @returns The figures, or why they cannot be shown.
 */
export function previewRule({ definition, sample, today, others }: PreviewInput): RulePreview {
  const day = definition.validFrom !== null && definition.validFrom > today ? definition.validFrom : today;
  if (definition.validUntil !== null && definition.validUntil < day) {
    return { kind: 'problem', message: 'Esta promoción ya terminó: ninguna venta la recibe.' };
  }
  const draft = { ...definition, active: true };
  const target = draft.target;
  const unitMilli = 1000;
  const quantityMilli = Math.max(definition.condition.minQuantityMilli, unitMilli);
  try {
    const quantity = quantityOf(quantityMilli, sample.unit);
    const rules: StoredPromotionRule[] = [{ id: DRAFT_ID, definition: draft }, ...others.map(({ id, definition: other }) => ({ id, definition: other }))];
    const evaluation = evaluatePromotions(
      rules,
      [
        {
          lineId: 'sample',
          // A rule of categories or brands is previewed as if the sample belonged to its first entry: the catalog has
          // neither field yet (ADR 0141).
          productId: sample.id,
          categoryCode: target.kind === 'categories' ? (target.categoryCodes[0] ?? null) : null,
          brand: target.kind === 'brands' ? (target.brands[0] ?? null) : null,
          unitPriceE4: parseUnitPriceE4(sample.unitPrice),
          quantity,
        },
      ],
      // Noon in Mexico City (UTC-6 all year), well inside the business day.
      { at: `${day}T12:00:00-06:00`, timeZone: BUSINESS_TIME_ZONE },
    );
    const line = evaluation.lines[0]!;
    const winner = line.ruleId;
    return {
      kind: 'ok',
      quantityMilli,
      baseCents: line.baseAmountCents,
      discountCents: line.discountCents,
      amountCents: line.amountCents,
      day,
      beatenBy: winner !== null && winner !== DRAFT_ID ? (others.find((other) => other.id === winner)?.name ?? 'otra promoción') : null,
    };
  } catch (error) {
    if (error instanceof MoneyError && error.code === 'fractional_piece') {
      return { kind: 'problem', message: 'Las piezas se venden enteras: la cantidad mínima no puede llevar decimales.' };
    }
    if (error instanceof MoneyError || error instanceof PromotionError) {
      return { kind: 'problem', message: 'No se pudo calcular el ejemplo con estos valores.' };
    }
    throw error;
  }
}
