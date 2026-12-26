'use server';

import { revalidatePath } from 'next/cache';
import { requestFromDraft, type CompositionDraft } from '@/lib/catalog/composition';
import { failureMessage } from '@/lib/catalog/core-api';
import type { UnitCode } from '@/lib/catalog/types';
import { getCoreApi } from '@/lib/server';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How saving the recipe and the options ended. */
export interface CompositionSaveState {
  error: string | null;
  saved: boolean;
}

/** A product that can go into a recipe or an option. */
export interface IngredientChoice {
  id: string;
  name: string;
  unit: UnitCode;
}

/**
 * Saves the recipe and the options of a product (F4-13, F4-14, ADR 0152). The registers receive them with the product
 * at their next sync.
 *
 * @param productId - The product, bound by the page.
 * @param draft - The rows of the editor.
 * @returns Whether it was saved, or what to fix.
 */
export async function saveCompositionAction(productId: string, draft: CompositionDraft): Promise<CompositionSaveState> {
  if (!UUID_PATTERN.test(productId)) {
    return { error: 'El producto no es válido.', saved: false };
  }
  const checked = requestFromDraft(draft);
  if (!checked.ok) {
    return { error: checked.error, saved: false };
  }
  const api = await getCoreApi();
  const result = await api.saveComposition(productId, checked.request);
  if (!result.ok) {
    return { error: failureMessage(result, 'El sistema central no aceptó la receta.'), saved: false };
  }
  revalidatePath(`/catalog/${productId}`);
  return { error: null, saved: true };
}

/**
 * Finds the products that can be an ingredient of another: any product but the one being edited.
 *
 * @param productId - The product being edited, which is never its own ingredient.
 * @param query - What the owner typed.
 * @returns Up to ten products, or none when the core did not answer.
 */
export async function findIngredientsAction(productId: string, query: string): Promise<IngredientChoice[]> {
  if (query.trim().length < 2) {
    return [];
  }
  const api = await getCoreApi();
  const result = await api.listProducts(query.slice(0, 100), 0);
  if (!result.ok) {
    return [];
  }
  return result.data.items
    .filter((product) => product.id !== productId && product.status === 'active')
    .slice(0, 10)
    .map((product) => ({ id: product.id, name: product.name, unit: product.unit }));
}
