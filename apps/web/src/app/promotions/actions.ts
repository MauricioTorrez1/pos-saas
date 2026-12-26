'use server';

import { parsePromotionRule, PromotionError } from '@pos-saas/promotions';
import { revalidatePath } from 'next/cache';
import { failureErrors, messageForCode, type RuleErrors } from '@/lib/promotions/messages';
import type { PickedProduct } from '@/lib/promotions/rule-form';
import { getCoreApi, getPromotionsApi } from '@/lib/server';

/** What a save answers to the form. */
export type SaveOutcome = { ok: true; id: string } | { ok: false; errors: RuleErrors };

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRODUCT_RESULTS = 20;

/** Checks the definition again on the server: the browser could have sent anything. */
function checked(definition: unknown): { ok: true; definition: unknown } | { ok: false; errors: RuleErrors } {
  try {
    return { ok: true, definition: parsePromotionRule(definition) };
  } catch (error) {
    if (error instanceof PromotionError) {
      const { field, message } = messageForCode(error.code);
      return { ok: false, errors: { [field]: message } };
    }
    throw error;
  }
}

/**
 * Creates a promotion rule. The page renders the UUIDv7, which the core takes as the idempotency key, so a double click
 * or a retry after a lost answer never creates two rules.
 *
 * @param id - The UUIDv7 of the new rule.
 * @param definition - The definition the form built.
 */
export async function createRuleAction(id: string, definition: unknown): Promise<SaveOutcome> {
  if (!UUID_V7.test(id)) {
    return { ok: false, errors: { form: 'Recarga la página y vuelve a intentarlo.' } };
  }
  const valid = checked(definition);
  if (!valid.ok) {
    return valid;
  }
  const result = await (await getPromotionsApi()).create(id, valid.definition);
  if (!result.ok) {
    return { ok: false, errors: failureErrors(result, 'create') };
  }
  revalidatePath('/promotions');
  return { ok: true, id: result.data.id };
}

/**
 * Saves the changes of a rule over the revision the owner saw; the core answers 409 if someone changed it meanwhile.
 *
 * @param id - The rule.
 * @param revision - The revision the form was loaded with.
 * @param definition - The definition the form built.
 */
export async function updateRuleAction(id: string, revision: number, definition: unknown): Promise<SaveOutcome> {
  const valid = checked(definition);
  if (!valid.ok) {
    return valid;
  }
  const result = await (await getPromotionsApi()).update(id, revision, valid.definition);
  if (!result.ok) {
    return { ok: false, errors: failureErrors(result, 'update') };
  }
  revalidatePath('/promotions');
  revalidatePath(`/promotions/${id}`);
  return { ok: true, id };
}

/**
 * Pauses or resumes a rule: the same definition with `active` changed, over the revision the list showed.
 *
 * @param id - The rule.
 * @param revision - The revision the list showed.
 * @param active - `false` to pause, `true` to resume.
 * @returns The sentence to show when it fails.
 */
export async function setRuleActiveAction(id: string, revision: number, active: boolean): Promise<{ error: string | null }> {
  const api = await getPromotionsApi();
  const listed = await api.list();
  if (!listed.ok) {
    return { error: failureErrors(listed, 'update').form ?? 'No se pudo cambiar la promoción.' };
  }
  const rule = listed.data.find((candidate) => candidate.id === id);
  if (!rule) {
    return { error: 'Esta promoción ya no existe; quizá alguien la archivó.' };
  }
  if (rule.revision !== revision) {
    return { error: 'Alguien cambió esta promoción mientras la veías. Recarga la página para ver cómo quedó.' };
  }
  const valid = checked({ ...(rule.definition as Record<string, unknown>), active });
  if (!valid.ok) {
    return { error: 'Este panel aún no puede cambiar esta promoción.' };
  }
  const result = await api.update(id, revision, valid.definition);
  if (!result.ok) {
    return { error: Object.values(failureErrors(result, 'update'))[0] ?? 'No se pudo cambiar la promoción.' };
  }
  revalidatePath('/promotions');
  return { error: null };
}

/**
 * Archives a rule: the core removes it logically, the registers stop applying it, and past sales keep pointing at it.
 *
 * @param id - The rule.
 * @returns The sentence to show when it fails.
 */
export async function archiveRuleAction(id: string): Promise<{ error: string | null }> {
  const result = await (await getPromotionsApi()).remove(id);
  if (!result.ok) {
    return { error: failureErrors(result, 'remove').form ?? 'No se pudo archivar la promoción.' };
  }
  revalidatePath('/promotions');
  return { error: null };
}

/**
 * Searches active products for the pickers of the form, with the same search as the catalog (name or exact code).
 *
 * @param query - What the owner typed.
 * @returns Up to 20 products, or the sentence to show when the core does not answer.
 */
export async function searchProductsAction(query: string): Promise<{ products: PickedProduct[]; error: string | null }> {
  if (query.trim().length === 0) {
    return { products: [], error: null };
  }
  const result = await (await getCoreApi()).listProducts(query, 0);
  if (!result.ok) {
    return { products: [], error: 'No se pudo buscar en el catálogo. Intenta de nuevo.' };
  }
  const products = result.data.items
    .filter((product) => product.status === 'active')
    .slice(0, PRODUCT_RESULTS)
    .map(({ id, name, unitPrice, unit }) => ({ id, name, unitPrice, unit }));
  return { products, error: null };
}

const DISCREPANCY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NOTE_LENGTH = 500;

/**
 * Marks a sale with a different promotion discount as reviewed (ADR 0146). The core audits it; a second click answers
 * the first review, so nothing is recorded twice.
 *
 * @param id - The flagged sale (the discrepancy id).
 * @param note - What the owner found, optional.
 * @returns The sentence to show when it fails.
 */
export async function reviewDiscrepancyAction(id: string, note: string): Promise<{ error: string | null }> {
  if (!DISCREPANCY_ID.test(id)) {
    return { error: 'Recarga la página y vuelve a intentarlo.' };
  }
  const clean = note.trim();
  if (clean.length > MAX_NOTE_LENGTH) {
    return { error: `La nota puede tener hasta ${MAX_NOTE_LENGTH} letras.` };
  }
  const result = await (await getPromotionsApi()).reviewDiscrepancy(id, clean.length > 0 ? clean : null);
  if (!result.ok) {
    return {
      error:
        result.status === 404
          ? 'Esta venta ya no está en la lista; recarga la página.'
          : 'El sistema central no respondió. Intenta de nuevo en un momento.',
    };
  }
  revalidatePath('/promotions/discrepancies');
  return { error: null };
}
