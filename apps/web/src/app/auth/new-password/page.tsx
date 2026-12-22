import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthCard, AuthField, AuthForm } from '@/components/auth/auth-form';
import { MIN_PASSWORD_LENGTH } from '@/lib/password-policy';
import { getConfig, getPendingSession } from '@/lib/server';
import { setPasswordAction } from '../actions';

export const metadata: Metadata = { title: 'Contraseña nueva' };
export const dynamic = 'force-dynamic';

/** Chooses the password after an invitation or a reset link, or changes it while signed in. */
export default async function NewPasswordPage() {
  if (getConfig().auth.provider !== 'supabase') {
    redirect('/dashboard');
  }
  const session = await getPendingSession();
  if (!session) {
    redirect('/?error=login_required');
  }
  if (session.mfa) {
    redirect(session.mfa === 'challenge' ? '/auth/mfa' : '/auth/mfa/enroll');
  }
  return (
    <AuthCard title="Contraseña nueva" lead="Elige una contraseña que no uses en otro lugar.">
      <AuthForm action={setPasswordAction} submitLabel="Guardar contraseña">
        <AuthField
          name="password"
          label="Contraseña nueva"
          type="password"
          autoComplete="new-password"
          hint={`Al menos ${MIN_PASSWORD_LENGTH} caracteres, con minúsculas, mayúsculas, números y símbolos.`}
        />
        <AuthField name="confirm" label="Repite la contraseña" type="password" autoComplete="new-password" />
      </AuthForm>
    </AuthCard>
  );
}
