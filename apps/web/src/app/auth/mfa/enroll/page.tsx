import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthCard, AuthField, AuthForm } from '@/components/auth/auth-form';
import { supabaseOf } from '@/lib/config';
import { getConfig, getPendingSession } from '@/lib/server';
import { enrollTotp, listFactors, unenrollFactor, type TotpEnrollment } from '@/lib/supabase-auth';
import { verifyTotpAction } from '../../actions';

export const metadata: Metadata = { title: 'Agregar app autenticadora' };
export const dynamic = 'force-dynamic';

/**
 * Starts a new enrollment, after dropping the ones that were never verified (a reload, an abandoned attempt), so
 * they do not pile up against the limit of factors.
 */
async function startEnrollment(accessToken: string): Promise<TotpEnrollment> {
  const auth = supabaseOf(getConfig());
  const factors = await listFactors(auth, accessToken);
  for (const factor of factors) {
    if (factor.factor_type === 'totp' && factor.status === 'unverified') {
      await unenrollFactor(auth, accessToken, factor.id);
    }
  }
  const verified = factors.filter((factor) => factor.status === 'verified').length;
  return enrollTotp(auth, accessToken, `Autenticador ${verified + 1} · ${new Date().toISOString().slice(0, 16)}`);
}

/**
 * Adds a TOTP factor. An owner lands here on the first sign-in, because the core requires `aal2` from an owner
 * (ADR 0118); anyone signed in may come back to add a second factor, which the ADR recommends since Supabase
 * gives no recovery codes.
 */
export default async function MfaEnrollPage() {
  const session = await getPendingSession();
  if (!session) {
    redirect('/?error=login_required');
  }
  if (session.mfa === 'challenge') {
    redirect('/auth/mfa');
  }
  let enrollment: TotpEnrollment;
  try {
    enrollment = await startEnrollment(session.accessToken);
  } catch (error) {
    console.error('TOTP enrollment could not start', error instanceof Error ? error.message : error);
    redirect('/?error=idp_unavailable');
  }
  const first = session.mfa === 'enroll';

  return (
    <AuthCard
      title={first ? 'Protege tu cuenta' : 'Agregar otro factor'}
      lead={
        first
          ? 'Como dueño necesitas un segundo paso al entrar. Escanea el código con una app autenticadora (Google Authenticator, Microsoft Authenticator o la de tu administrador de contraseñas).'
          : 'Escanea el código con otra app o en otro teléfono, por si pierdes el primero.'
      }
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- an SVG data URL from Supabase, not a remote image */}
      <img src={enrollment.qrCode} alt="Código QR para tu app autenticadora" width={200} height={200} />
      <p className="home__hint">
        ¿No puedes escanear? Escribe esta clave en la app: <code className="mono">{enrollment.secret}</code>
      </p>
      <AuthForm action={verifyTotpAction} submitLabel="Activar">
        <input type="hidden" name="factorId" value={enrollment.id} />
        <AuthField
          name="code"
          label="Código que muestra la app"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
        />
      </AuthForm>
      <p className="home__hint">Te recomendamos registrar dos factores: Supabase no da códigos de respaldo.</p>
    </AuthCard>
  );
}
