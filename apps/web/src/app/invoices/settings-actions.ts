'use server';

import { revalidatePath } from 'next/cache';
import { settingsFailureMessage } from '@/lib/invoicing/messages';
import { EMPTY_SETTINGS_STATE, SALE_IN_GLOBAL_POLICIES, type SaleInGlobalPolicy, type SettingsActionState } from '@/lib/invoicing/types';
import { getInvoicingApi } from '@/lib/server';

function isPolicy(value: unknown): value is SaleInGlobalPolicy {
  return typeof value === 'string' && (SALE_IN_GLOBAL_POLICIES as readonly string[]).includes(value);
}

/**
 * Saves what the business does with a sale already in a stamped global (ADR 0092). Only the owner holds
 * `invoice.settings`; the core answers 403 to anyone else.
 *
 * Fields: `saleInGlobalPolicy` (`refuse`, `store_only` or `allow`).
 */
export async function settingsAction(_previous: SettingsActionState, data: FormData): Promise<SettingsActionState> {
  const policy = data.get('saleInGlobalPolicy');
  if (!isPolicy(policy)) {
    return { ...EMPTY_SETTINGS_STATE, error: 'Elige una de las tres opciones.' };
  }
  const api = await getInvoicingApi();
  const saved = await api.changeSettings({ saleInGlobalPolicy: policy });
  revalidatePath('/invoices');
  return saved.ok
    ? { saved: saved.data.saleInGlobalPolicy, error: null }
    : { ...EMPTY_SETTINGS_STATE, error: settingsFailureMessage(saved) };
}
