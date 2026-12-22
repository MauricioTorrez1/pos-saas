import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthCard, AuthField, AuthForm } from '@/components/auth/auth-form';
import { getPendingSession } from '@/lib/server';
import { verifyTotpAction } from '../actions';

export const metadata: Metadata = { title: 'Código de verificación' };
export const dynamic = 'force-dynamic';

/** Second step of a sign-in for an account with a TOTP factor: the code raises the session to `aal2`. */
export default async function MfaChallengePage() {
  const session = await getPendingSession();
  if (!session) {
    redirect('/?error=login_required');
  }
  if (session.mfa === 'enroll') {
    redirect('/auth/mfa/enroll');
  }
  if (!session.mfa) {
    redirect('/dashboard');
  }
  return (
    <AuthCard title="Código de verificación" lead="Abre tu app autenticadora y escribe el código de 6 números.">
      <AuthForm action={verifyTotpAction} submitLabel="Verificar">
        <AuthField
          name="code"
          label="Código"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
        />
      </AuthForm>
      <form method="post" action="/auth/logout" className="home__hint">
        <button type="submit" className="button button--quiet">
          Salir
        </button>
      </form>
      <p className="home__hint">
        ¿Perdiste tu teléfono? Usa el código de tu segundo factor. Si perdiste los dos, habla con el soporte del sistema.
      </p>
    </AuthCard>
  );
}
