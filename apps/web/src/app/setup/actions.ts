'use server';

import { redirect } from 'next/navigation';
import { readSetupForm } from '@/lib/onboarding/onboarding';
import { getOnboardingApi } from '@/lib/server';

/**
 * Runs the setup wizard and comes back to it. Running it again replaces its choices without duplicating anything.
 *
 * @param form - `businessType`, optionally `customModules` with the checked `modules`, and `ticketHeader`.
 */
export async function applySetupAction(form: FormData): Promise<void> {
  const read = readSetupForm(form);
  if ('problem' in read) {
    redirect('/setup?failed=invalid');
  }
  const result = await (await getOnboardingApi()).applySetup(read.request);
  if (result.ok) {
    redirect('/setup?saved=1');
  }
  redirect(`/setup?failed=${result.status === 403 ? 'forbidden' : result.status === 400 ? 'invalid' : 'unavailable'}`);
}
