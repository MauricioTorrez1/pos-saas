'use server';

import { redirect } from 'next/navigation';
import { branchFailureOf, branchFailureText, readBranchForm, readBranchName, readRegisterForm } from '@/lib/branches/branches';
import { planLimitMessage } from '@/lib/onboarding/onboarding';
import { getBranchesApi } from '@/lib/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Creates a branch and comes back to the list.
 *
 * @param form - `code` and `name`.
 */
export async function createBranchAction(form: FormData): Promise<void> {
  const branch = readBranchForm(form);
  if (branch === null) {
    redirect('/branches?failed=invalid');
  }
  const result = await (await getBranchesApi()).create(branch.code, branch.name);
  redirect(result.ok ? `/branches?created=${encodeURIComponent(result.data.code)}` : `/branches?failed=${branchFailureOf(result.status, result.problem.code)}`);
}

/**
 * Renames a branch; its code stays.
 *
 * @param form - `id` and `name`.
 */
export async function renameBranchAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  const name = readBranchName(form);
  if (!UUID.test(id) || name === null) {
    redirect('/branches?failed=invalid');
  }
  const result = await (await getBranchesApi()).rename(id, name);
  redirect(result.ok ? '/branches?renamed=1' : `/branches?failed=${branchFailureOf(result.status, result.problem.code)}`);
}

/** What the new-register form shows: the one-time key, or why there is none. */
export interface RegisterCodeState {
  code: string | null;
  expiresAt: string | null;
  error: string | null;
}

/**
 * Issues the one-time key that enrolls a new register in a branch. The key comes back in the state, never in a URL,
 * because whoever holds it can enroll a register.
 *
 * @param _previous - The state of the last submission.
 * @param form - `branchId`, `registerCode` and `registerName`.
 * @returns The key and when it expires, or the reason it was not issued.
 */
export async function issueRegisterCodeAction(_previous: RegisterCodeState, form: FormData): Promise<RegisterCodeState> {
  const branchId = String(form.get('branchId') ?? '');
  const register = readRegisterForm(form);
  if (!UUID.test(branchId) || register === null) {
    return { code: null, expiresAt: null, error: 'Revisa la clave de la caja (de 1 a 10 letras mayúsculas o números) y su nombre.' };
  }
  const result = await (await getBranchesApi()).issueRegisterCode(branchId, register.registerCode, register.registerName);
  if (result.ok) {
    return { code: result.data.code, expiresAt: result.data.expiresAt, error: null };
  }
  const error =
    planLimitMessage(result.status, result.problem) ??
    (result.status === 409 ? 'Ya hay una caja con esa clave. Usa otra.' : branchFailureText(branchFailureOf(result.status)));
  return { code: null, expiresAt: null, error };
}
