/**
 * The recipe and the options of a product as the panel edits them (F4-13, F4-14, ADR 0152). The core keeps quantities in
 * thousandths and prices in cents; the owner types them as decimals, so this module turns one into the other without
 * ever going through a floating-point number.
 */

import { parseDecimalInput } from './decimal-text';
import type { UnitCode } from './types';

/** At most this many ingredients in a recipe or an option, and this many groups and options, as the core accepts. */
export const COMPOSITION_LIMITS = { ingredients: 30, groups: 10, options: 30, maxSelections: 30 } as const;

/** One ingredient, as the core answers it. */
export interface IngredientView {
  ingredientId: string;
  name: string;
  unit: UnitCode;
  quantityMilli: number;
}

/** One option of a group, as the core answers it. */
export interface OptionView {
  id: string;
  name: string;
  priceCents: number;
  ingredients: IngredientView[];
}

/** One group of options, as the core answers it. */
export interface GroupView {
  id: string;
  name: string;
  minSelections: number;
  maxSelections: number;
  options: OptionView[];
}

/** `GET /products/{id}/composition`. */
export interface CompositionView {
  productId: string;
  sellable: boolean;
  recipe: IngredientView[];
  modifierGroups: GroupView[];
}

/** What `PUT /products/{id}/composition` takes. */
export interface CompositionRequest {
  sellable: boolean;
  recipe: { ingredientId: string; quantityMilli: number }[];
  modifierGroups: {
    id: string;
    name: string;
    minSelections: number;
    maxSelections: number;
    options: { id: string; name: string; priceCents: number; ingredients: { ingredientId: string; quantityMilli: number }[] }[];
  }[];
}

/** An ingredient row of the editor: the quantity is what the owner typed, in the unit of the ingredient. */
export interface IngredientDraft {
  ingredientId: string;
  name: string;
  unit: UnitCode;
  quantity: string;
}

/** An option row of the editor: the price is what the owner typed, in pesos. */
export interface OptionDraft {
  id: string;
  name: string;
  price: string;
  ingredients: IngredientDraft[];
}

/** A group of the editor. */
export interface GroupDraft {
  id: string;
  name: string;
  minSelections: string;
  maxSelections: string;
  options: OptionDraft[];
}

/** The whole editor. */
export interface CompositionDraft {
  sellable: boolean;
  recipe: IngredientDraft[];
  groups: GroupDraft[];
}

/**
 * Writes thousandths as the decimal text the owner reads: 80 is «0.08», 1500 is «1.5».
 *
 * @param milli - Thousandths of a unit.
 * @returns The quantity without trailing zeros.
 */
export function milliText(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const fraction = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction === '' ? String(whole) : `${whole}.${fraction}`;
}

/**
 * Writes cents as pesos with two decimals: 1500 is «15.00».
 *
 * @param cents - An amount in cents.
 * @returns The amount as text.
 */
export function centsText(cents: number): string {
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Reads fixed-scale decimal text as an integer of its smallest unit: «0.080» with scale 3 is 80. */
function scaledInteger(input: string, scale: number): number | null {
  const text = parseDecimalInput(input, scale);
  return text === null ? null : Number.parseInt(text.replace('.', ''), 10);
}

/**
 * Turns what the core answered into the rows of the editor.
 *
 * @param view - The composition of the product.
 * @returns The draft the editor starts from.
 */
export function draftFromComposition(view: CompositionView): CompositionDraft {
  const ingredient = (item: IngredientView): IngredientDraft => ({ ingredientId: item.ingredientId, name: item.name, unit: item.unit, quantity: milliText(item.quantityMilli) });
  return {
    sellable: view.sellable,
    recipe: view.recipe.map(ingredient),
    groups: view.modifierGroups.map((group) => ({
      id: group.id,
      name: group.name,
      minSelections: String(group.minSelections),
      maxSelections: String(group.maxSelections),
      options: group.options.map((option) => ({ id: option.id, name: option.name, price: centsText(option.priceCents), ingredients: option.ingredients.map(ingredient) })),
    })),
  };
}

/**
 * Checks the editor and turns it into what the core takes. The core checks it again; this only spares the owner a trip
 * for what can be told here, in Spanish.
 *
 * @param draft - The rows of the editor.
 * @returns The request, or the first thing the owner has to fix.
 */
export function requestFromDraft(draft: CompositionDraft): { ok: true; request: CompositionRequest } | { ok: false; error: string } {
  type Parsed = { error: string } | { parsed: { ingredientId: string; quantityMilli: number }[] };
  const ingredients = (items: IngredientDraft[], where: string): Parsed => {
    if (items.length > COMPOSITION_LIMITS.ingredients) {
      return { error: `${where} admite ${COMPOSITION_LIMITS.ingredients} ingredientes como máximo.` };
    }
    const seen = new Set<string>();
    const parsed: { ingredientId: string; quantityMilli: number }[] = [];
    for (const item of items) {
      const quantityMilli = scaledInteger(item.quantity, 3);
      if (quantityMilli === null || quantityMilli <= 0) {
        return { error: `Escribe cuánto lleva de ${item.name} (${where}), mayor que cero y con hasta 3 decimales.` };
      }
      if (item.unit === 'piece' && quantityMilli % 1000 !== 0) {
        return { error: `${item.name} se usa por pieza completa (${where}).` };
      }
      if (seen.has(item.ingredientId)) {
        return { error: `${item.name} aparece dos veces en ${where}.` };
      }
      seen.add(item.ingredientId);
      parsed.push({ ingredientId: item.ingredientId, quantityMilli });
    }
    return { parsed };
  };

  const recipe = ingredients(draft.recipe, 'la receta');
  if ('error' in recipe) {
    return { ok: false, error: recipe.error };
  }
  if (draft.groups.length > COMPOSITION_LIMITS.groups) {
    return { ok: false, error: `Un producto admite ${COMPOSITION_LIMITS.groups} grupos de extras como máximo.` };
  }
  const modifierGroups: CompositionRequest['modifierGroups'] = [];
  for (const group of draft.groups) {
    const name = group.name.trim();
    if (name === '' || name.length > 60) {
      return { ok: false, error: 'Cada grupo necesita un nombre de hasta 60 letras.' };
    }
    const minSelections = scaledInteger(group.minSelections, 0);
    const maxSelections = scaledInteger(group.maxSelections, 0);
    if (minSelections === null || maxSelections === null || maxSelections < 1 || maxSelections > COMPOSITION_LIMITS.maxSelections || minSelections > maxSelections) {
      return { ok: false, error: `Revisa el mínimo y el máximo de ${name}: el máximo va de 1 a 30 y el mínimo no lo pasa.` };
    }
    if (group.options.length === 0 || group.options.length > COMPOSITION_LIMITS.options) {
      return { ok: false, error: `${name} necesita de 1 a ${COMPOSITION_LIMITS.options} opciones.` };
    }
    if (minSelections > group.options.length) {
      return { ok: false, error: `${name} pide elegir ${minSelections} y tiene ${group.options.length} opciones.` };
    }
    const options: CompositionRequest['modifierGroups'][number]['options'] = [];
    for (const option of group.options) {
      const optionName = option.name.trim();
      if (optionName === '' || optionName.length > 60) {
        return { ok: false, error: `Cada opción de ${name} necesita un nombre de hasta 60 letras.` };
      }
      const priceCents = scaledInteger(option.price === '' ? '0' : option.price, 2);
      if (priceCents === null) {
        return { ok: false, error: `Escribe el precio de ${optionName} en pesos, con hasta 2 decimales (0 si no cuesta).` };
      }
      const optionIngredients = ingredients(option.ingredients, optionName);
      if ('error' in optionIngredients) {
        return { ok: false, error: optionIngredients.error };
      }
      options.push({ id: option.id, name: optionName, priceCents, ingredients: optionIngredients.parsed });
    }
    modifierGroups.push({ id: group.id, name, minSelections, maxSelections, options });
  }
  return { ok: true, request: { sellable: draft.sellable, recipe: recipe.parsed, modifierGroups } };
}
