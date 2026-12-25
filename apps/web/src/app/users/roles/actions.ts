'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { AuthFormState } from '@/lib/auth-messages';
import { assignmentFromValue, roleDraftFromForm, roleFailureMessage } from '@/lib/roles/roles-api';
import { getRolesApi } from '@/lib/server';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Creates a custom role (F4-07, ADR 0142). The UUIDv7 rendered by the page is its id, so a double submit creates one.
 *
 * @param _previous - The state of the last submit, unused.
 * @param data - The form: `id`, `name`, `baseRole` and the ticked `permission` boxes.
 * @returns What to tell the owner; on success it goes back to the list.
 */
export async function createRoleAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const id = data.get('id');
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    return { message: 'Recarga la página y vuelve a intentar.', severity: 'danger' };
  }
  const parsed = roleDraftFromForm(data);
  if ('problem' in parsed) {
    return { message: parsed.problem, severity: 'danger' };
  }
  const result = await (await getRolesApi()).create(id, parsed.draft);
  if (!result.ok) {
    return { message: roleFailureMessage(result), severity: 'danger' };
  }
  revalidatePath('/users/roles');
  redirect('/users/roles');
}

/**
 * Changes a custom role. Its people get the new permissions on their next request to the core.
 *
 * @param id - The role, bound by the page.
 * @param _previous - The state of the last submit, unused.
 * @param data - The form: `name`, `baseRole` and the ticked `permission` boxes.
 * @returns What to tell the owner; on success it goes back to the list.
 */
export async function updateRoleAction(id: string, _previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  if (!UUID_PATTERN.test(id)) {
    return { message: 'Recarga la página y vuelve a intentar.', severity: 'danger' };
  }
  const parsed = roleDraftFromForm(data);
  if ('problem' in parsed) {
    return { message: parsed.problem, severity: 'danger' };
  }
  const result = await (await getRolesApi()).update(id, parsed.draft);
  if (!result.ok) {
    return { message: roleFailureMessage(result), severity: 'danger' };
  }
  revalidatePath('/users/roles');
  revalidatePath('/users');
  redirect('/users/roles');
}

/**
 * Removes a custom role nobody has.
 *
 * @param id - The role.
 * @returns An error to show, or `null`.
 */
export async function removeRoleAction(id: string): Promise<{ error: string | null }> {
  if (!UUID_PATTERN.test(id)) {
    return { error: 'Recarga la página y vuelve a intentar.' };
  }
  const result = await (await getRolesApi()).remove(id);
  if (!result.ok) {
    return { error: roleFailureMessage(result) };
  }
  revalidatePath('/users/roles');
  return { error: null };
}

/**
 * Gives a person a built-in role or a custom role.
 *
 * @param userId - The person, bound by the page.
 * @param value - `owner`, `manager`, `cashier` or `custom:<id>`.
 * @returns An error to show, or `null`.
 */
export async function assignRoleAction(userId: string, value: string): Promise<{ error: string | null }> {
  const assignment = assignmentFromValue(value);
  if (!UUID_PATTERN.test(userId) || assignment === null) {
    return { error: 'Recarga la página y vuelve a intentar.' };
  }
  const result = await (await getRolesApi()).assign(userId, assignment);
  if (!result.ok) {
    return { error: roleFailureMessage(result) };
  }
  revalidatePath('/users');
  revalidatePath('/users/roles');
  return { error: null };
}
