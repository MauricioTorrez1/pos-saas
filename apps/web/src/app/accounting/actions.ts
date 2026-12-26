'use server';

import { redirect } from 'next/navigation';
import { failureOf, readEntryForm } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TEXT = 300;

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim().slice(0, MAX_TEXT);
}

/** Writes now the entries of the cuts, collections and purchases that have none yet, and says how many. */
export async function generateAction(): Promise<void> {
  const result = await (await getAccountingApi()).generate();
  redirect(
    result.ok
      ? `/accounting?generated=${result.data.created}&pending=${result.data.failed}`
      : `/accounting?failed=${failureOf(result.status)}`,
  );
}

/**
 * Records an entry the owner typed. A problem the form can see comes back to the form in plain words.
 *
 * @param form - The fields of the manual entry form.
 */
export async function recordEntryAction(form: FormData): Promise<void> {
  const read = readEntryForm(form);
  if (!read.ok) {
    redirect(`/accounting/entries/new?problem=${encodeURIComponent(read.problem)}`);
  }
  const result = await (await getAccountingApi()).record(read.entry);
  redirect(
    result.ok ? `/accounting/entries/${result.data.id}?recorded=1` : `/accounting/entries/new?failed=${failureOf(result.status)}`,
  );
}

/**
 * Reverses an entry with a new one that swaps its lines. The original stays as it was.
 *
 * @param form - `id` and `reason`.
 */
export async function reverseAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  const reason = text(form, 'reason');
  if (!UUID.test(id)) {
    redirect('/accounting?failed=not_found');
  }
  if (reason === '') {
    redirect(`/accounting/entries/${id}?failed=invalid`);
  }
  const result = await (await getAccountingApi()).reverse(id, reason);
  redirect(result.ok ? `/accounting/entries/${result.data.id}?reversed=1` : `/accounting/entries/${id}?failed=${failureOf(result.status)}`);
}

/**
 * Adds an account to the chart under a SAT grouping code.
 *
 * @param form - `number`, `name` and `satCode`.
 */
export async function createAccountAction(form: FormData): Promise<void> {
  const result = await (await getAccountingApi()).createAccount(text(form, 'number'), text(form, 'name'), text(form, 'satCode'));
  redirect(result.ok ? '/accounting/accounts?created=1' : `/accounting/accounts?failed=${failureOf(result.status)}`);
}

/**
 * Renames an account, or turns it off or on.
 *
 * @param form - `id`, `name` and the `active` checkbox.
 */
export async function changeAccountAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  if (!UUID.test(id)) {
    redirect('/accounting/accounts?failed=not_found');
  }
  const result = await (await getAccountingApi()).changeAccount(id, text(form, 'name'), form.get('active') === 'on');
  redirect(result.ok ? '/accounting/accounts?changed=1' : `/accounting/accounts?failed=${failureOf(result.status)}`);
}

/**
 * Stores the RFC the SAT files carry.
 *
 * @param form - `rfc`.
 */
export async function saveRfcAction(form: FormData): Promise<void> {
  const result = await (await getAccountingApi()).changeRfc(text(form, 'rfc'));
  redirect(result.ok ? '/accounting/export?saved=1' : `/accounting/export?failed=${failureOf(result.status)}`);
}
