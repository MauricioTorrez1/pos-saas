'use server';

import { revalidatePath } from 'next/cache';
import type { AuthFormState } from '@/lib/auth-messages';
import { getUsersApi } from '@/lib/server';
import { invitationFromForm, userFailureMessage } from '@/lib/users/users-api';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Invites a person into the business of the owner (AUTH-05). The core takes the business from the token and sends the
 * invitation e-mail through Supabase; the secret key never leaves the core.
 *
 * @param _previous - The state of the last submit, unused.
 * @param data - The form, with `idempotencyKey`, `email`, `displayName` and `role`.
 * @returns What to tell the owner.
 */
export async function inviteUserAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const key = data.get('idempotencyKey');
  if (typeof key !== 'string' || !UUID_PATTERN.test(key)) {
    return { message: 'Recarga la página y vuelve a intentar.', severity: 'danger' };
  }
  const parsed = invitationFromForm(data);
  if ('problem' in parsed) {
    return { message: parsed.problem, severity: 'danger' };
  }
  const result = await (await getUsersApi()).invite(key, parsed.request);
  if (!result.ok) {
    return { message: userFailureMessage(result), severity: 'danger' };
  }
  // A new key is rendered with the list, so the next invitation is a new one.
  revalidatePath('/users');
  return {
    message: `Listo: mandamos la invitación a ${parsed.request.email}. La persona elige su contraseña desde el correo.`,
    severity: 'ok',
  };
}

/**
 * Deactivates a person of the business of the owner: they cannot enter the panel any more and their account is deleted.
 *
 * @param id - The person.
 * @returns An error to show, or `null`.
 */
export async function deactivateUserAction(id: string): Promise<{ error: string | null }> {
  if (!UUID_PATTERN.test(id)) {
    return { error: 'Recarga la página y vuelve a intentar.' };
  }
  const result = await (await getUsersApi()).deactivate(id);
  if (!result.ok) {
    return { error: userFailureMessage(result) };
  }
  revalidatePath('/users');
  return { error: null };
}
