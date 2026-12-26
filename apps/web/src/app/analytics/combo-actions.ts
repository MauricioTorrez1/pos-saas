'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  createComboDecisionsApi,
  decisionFailureMessage,
  DISMISS_DAYS,
  readSuggestionParams,
} from '@/lib/analytics/combo-decisions';
import { formatCents, parsePesosToCents } from '@/lib/invoicing/messages';
import { getConfig, requireSession } from '@/lib/server';

/** What the approval form shows after a refused save. */
export interface ApprovalState {
  error: string | null;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** Reads the pair and the suggestion from the hidden fields, as the page wrote them. */
function suggestionOf(data: FormData) {
  return readSuggestionParams({
    a: text(data, 'a'),
    b: text(data, 'b'),
    on: text(data, 'on'),
    lift: text(data, 'lift'),
    attach: text(data, 'attach'),
    baskets: text(data, 'baskets'),
  });
}

/**
 * Approves a combo: the core checks the price against the minimum margin with today's costs and creates the
 * `bundle_price` rule the registers download (ADR 0146). The page renders the UUIDv7, so a double click never makes two.
 *
 * Fields: `id`, `price` (pesos, VAT included), `validFrom`, `validUntil` (empty for no end) and the suggestion.
 */
export async function approveComboAction(_previous: ApprovalState, data: FormData): Promise<ApprovalState> {
  const id = text(data, 'id');
  const picked = suggestionOf(data);
  if (!UUID_V7.test(id) || picked === null) {
    return { error: 'Vuelve a la pestaña «Combos» y abre el combo otra vez.' };
  }
  const price = parsePesosToCents(text(data, 'price'));
  if (price === null) {
    return { error: 'Escribe el precio del combo en pesos, con dos decimales como máximo (por ejemplo 120 o 119.50).' };
  }
  const validFrom = text(data, 'validFrom');
  const validUntil = text(data, 'validUntil');
  if (!DAY.test(validFrom) || (validUntil !== '' && !DAY.test(validUntil))) {
    return { error: 'Elige el día en que empieza la promoción; el día final es opcional.' };
  }
  const session = await requireSession();
  const result = await createComboDecisionsApi(getConfig(), session.accessToken).approve({
    id,
    productIds: picked.productIds,
    bundlePriceCents: price,
    validFrom,
    validUntil: validUntil === '' ? null : validUntil,
    suggestion: picked.suggestion,
  });
  if (!result.ok) {
    return { error: decisionFailureMessage(result, formatCents) };
  }
  revalidatePath('/analytics');
  revalidatePath('/promotions');
  redirect('/analytics?tab=combos&combo=approved');
}

/**
 * Dismisses a combo for the days the owner picked; the tab stops showing it until then (ADR 0146).
 *
 * Fields: `id` (the UUIDv7 the page rendered), `days` and the suggestion.
 */
export async function dismissComboAction(data: FormData): Promise<void> {
  const id = text(data, 'id');
  const days = Number(text(data, 'days'));
  const picked = suggestionOf(data);
  if (!UUID_V7.test(id) || picked === null || !DISMISS_DAYS.includes(days as (typeof DISMISS_DAYS)[number])) {
    redirect('/analytics?tab=combos&combo=dismiss_failed');
  }
  const session = await requireSession();
  const result = await createComboDecisionsApi(getConfig(), session.accessToken).dismiss({
    id,
    productIds: picked.productIds,
    days,
    suggestion: picked.suggestion,
  });
  revalidatePath('/analytics');
  redirect(result.ok ? '/analytics?tab=combos&combo=dismissed' : '/analytics?tab=combos&combo=dismiss_failed');
}
