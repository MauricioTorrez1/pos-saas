'use server';

import { redirect } from 'next/navigation';
import { failureOf, readThresholdsForm } from '@/lib/alerts/alerts';
import { getAlertsApi } from '@/lib/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NOTE = 500;

/** Runs the rules now and comes back to the list with how many alerts are new. */
export async function evaluateAction(): Promise<void> {
  const result = await (await getAlertsApi()).evaluate();
  redirect(result.ok ? `/alerts?checked=${result.data.created}` : `/alerts?failed=${failureOf(result.status)}`);
}

/**
 * Marks an alert as looked into or as nothing, with an optional note.
 *
 * @param form - `id`, `decision` (`acknowledge` or `dismiss`) and `note`.
 */
export async function reviewAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  const decision = form.get('decision') === 'dismiss' ? 'dismiss' : 'acknowledge';
  const note = String(form.get('note') ?? '').trim().slice(0, MAX_NOTE);
  if (!UUID.test(id)) {
    redirect('/alerts?failed=not_found');
  }
  const result = await (await getAlertsApi()).review(id, decision, note === '' ? null : note);
  redirect(result.ok ? `/alerts/${id}?reviewed=${decision}` : `/alerts/${id}?failed=${failureOf(result.status)}`);
}

/**
 * Saves the thresholds of the rules.
 *
 * @param form - Every field of the thresholds form.
 */
export async function saveSettingsAction(form: FormData): Promise<void> {
  const read = readThresholdsForm(form);
  if (!read.ok) {
    redirect(`/alerts/settings?invalid=${read.field}`);
  }
  const result = await (await getAlertsApi()).changeSettings(read.thresholds);
  redirect(result.ok ? '/alerts/settings?saved=1' : `/alerts/settings?failed=${failureOf(result.status)}`);
}
