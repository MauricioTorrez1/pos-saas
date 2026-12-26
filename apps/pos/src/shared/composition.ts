import type { Unit } from '@pos-saas/money';

/** Thousandths per unit: quantities are kept in thousandths (ADR 0011). */
const MILLI_PER_UNIT = 1000;
/** Ten-thousandths of a peso per cent. */
const E4_PER_CENT = 100;

/** What one unit of a product, or of an option, takes out of one ingredient (F4-13, ADR 0152). */
export interface RecipeIngredient {
  readonly ingredientId: string;
  readonly unit: Unit;
  /** Thousandths of the unit of the ingredient: 0.080 kg is 80. */
  readonly quantityMilli: number;
}

/** One option a customer can choose, such as «Nutella» (F4-14). */
export interface ModifierOption {
  readonly id: string;
  readonly name: string;
  /** What it adds to one unit of the product, VAT included, in cents. 0 for a free option. */
  readonly priceCents: number;
  readonly ingredients: readonly RecipeIngredient[];
}

/** A group of options, such as «Toppings», with how many the customer must and may choose. */
export interface ModifierGroup {
  readonly id: string;
  readonly name: string;
  readonly minSelections: number;
  readonly maxSelections: number;
  readonly options: readonly ModifierOption[];
}

/** An option as a sale keeps it: with the names and the price it had, so the ticket reads the same later. */
export interface SaleModifier {
  readonly optionId: string;
  readonly groupName: string;
  readonly optionName: string;
  /** Per unit of the line, in cents. */
  readonly priceCents: number;
}

/** What a whole line took out of one ingredient. */
export interface LineIngredient {
  readonly productId: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
}

/** Why a choice of options is not one the product accepts. */
export type SelectionProblem =
  | { readonly kind: 'unknown_option'; readonly optionId: string }
  | { readonly kind: 'repeated_option'; readonly optionId: string }
  | { readonly kind: 'too_few'; readonly groupName: string; readonly minSelections: number }
  | { readonly kind: 'too_many'; readonly groupName: string; readonly maxSelections: number };

/**
 * Tells whether a product has a recipe or options, which only the sale knows how to sell (ADR 0152): a layaway or a quote
 * keeps the product alone.
 *
 * @param product - The product of the catalog.
 * @returns `true` when it has a recipe or a group of options.
 */
export function isComposed(product: { readonly recipe?: readonly unknown[]; readonly modifierGroups?: readonly unknown[] }): boolean {
  return (product.recipe?.length ?? 0) > 0 || (product.modifierGroups?.length ?? 0) > 0;
}

/**
 * Checks the options chosen for a product against its groups and turns them into what the sale keeps, in the order of
 * the groups and options of the product, so the same choice always gives the same line.
 *
 * @param groups - The groups of the product.
 * @param optionIds - The ids the cashier chose.
 * @returns The modifiers, or the first problem found.
 */
export function selectModifiers(
  groups: readonly ModifierGroup[],
  optionIds: readonly string[],
): { readonly modifiers: readonly SaleModifier[] } | { readonly problem: SelectionProblem } {
  const chosen = new Set<string>();
  for (const optionId of optionIds) {
    if (chosen.has(optionId)) {
      return { problem: { kind: 'repeated_option', optionId } };
    }
    chosen.add(optionId);
  }
  const known = new Set(groups.flatMap((group) => group.options.map((option) => option.id)));
  const unknown = optionIds.find((optionId) => !known.has(optionId));
  if (unknown !== undefined) {
    return { problem: { kind: 'unknown_option', optionId: unknown } };
  }
  const modifiers: SaleModifier[] = [];
  for (const group of groups) {
    const picked = group.options.filter((option) => chosen.has(option.id));
    if (picked.length < group.minSelections) {
      return { problem: { kind: 'too_few', groupName: group.name, minSelections: group.minSelections } };
    }
    if (picked.length > group.maxSelections) {
      return { problem: { kind: 'too_many', groupName: group.name, maxSelections: group.maxSelections } };
    }
    modifiers.push(...picked.map((option) => ({ optionId: option.id, groupName: group.name, optionName: option.name, priceCents: option.priceCents })));
  }
  return { modifiers };
}

/**
 * Tells how much the modifiers add to the price of one unit, in the ten-thousandths of a unit price.
 *
 * @param modifiers - The modifiers of the line.
 * @returns The sum of their prices times 100; 0 when there are none.
 */
export function modifiersE4(modifiers: readonly SaleModifier[] | undefined): number {
  return (modifiers ?? []).reduce((total, modifier) => total + modifier.priceCents * E4_PER_CENT, 0);
}

/**
 * Works out what a whole line takes out of each ingredient: the recipe of the product and the ingredients of each
 * option chosen, per unit, times the units of the line, added by ingredient in the order they first appear. Only products
 * sold by the piece have a recipe or options (ADR 0152), so the result is always exact.
 *
 * @param recipe - What one unit of the product takes.
 * @param options - The options chosen, with their ingredients.
 * @param quantityMilli - The quantity of the line, in thousandths of a piece.
 * @returns One entry per ingredient; empty for a product without recipe or options with ingredients.
 */
export function lineIngredientsOf(
  recipe: readonly RecipeIngredient[],
  options: readonly Pick<ModifierOption, 'ingredients'>[],
  quantityMilli: number,
): LineIngredient[] {
  const byIngredient = new Map<string, { unit: Unit; perUnitMilli: number }>();
  for (const item of [...recipe, ...options.flatMap((option) => option.ingredients)]) {
    const known = byIngredient.get(item.ingredientId);
    byIngredient.set(item.ingredientId, { unit: item.unit, perUnitMilli: (known?.perUnitMilli ?? 0) + item.quantityMilli });
  }
  return [...byIngredient].map(([productId, { unit, perUnitMilli }]) => ({
    productId,
    unit,
    quantityMilli: Math.round((perUnitMilli * quantityMilli) / MILLI_PER_UNIT),
  }));
}

/**
 * Works out what a return puts back into each ingredient of a line: its share of what the line took, counted on all the
 * units returned so far, so several partial returns never give back more than the line took.
 *
 * @param taken - What the whole line took.
 * @param lineQuantityMilli - The quantity sold on the line.
 * @param returnedBeforeMilli - What earlier returns already took back of the line.
 * @param returningMilli - What this return takes back.
 * @returns One entry per ingredient that gets something back.
 */
export function returnedIngredientsOf(
  taken: readonly LineIngredient[],
  lineQuantityMilli: number,
  returnedBeforeMilli: number,
  returningMilli: number,
): LineIngredient[] {
  const shareOf = (quantityMilli: number, units: number): number => Math.floor((quantityMilli * units) / lineQuantityMilli);
  return taken
    .map((item) => ({
      ...item,
      quantityMilli: shareOf(item.quantityMilli, returnedBeforeMilli + returningMilli) - shareOf(item.quantityMilli, returnedBeforeMilli),
    }))
    .filter((item) => item.quantityMilli > 0);
}
