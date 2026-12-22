import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard, AuthField, AuthForm } from '@/components/auth/auth-form';
import { getConfig } from '@/lib/server';
import { requestResetAction } from '../actions';

export const metadata: Metadata = { title: 'Restablecer contraseña' };
export const dynamic = 'force-dynamic';

/** Asks for the e-mail and sends the link to choose a new password. */
export default async function ResetPage() {
  const config = getConfig();
  if (config.auth.provider !== 'supabase') {
    redirect('/auth/login');
  }
  return (
    <AuthCard title="Restablecer contraseña" lead="Te mandaremos un enlace para elegir una contraseña nueva.">
      <AuthForm action={requestResetAction} submitLabel="Enviar enlace" turnstileSiteKey={config.auth.turnstileSiteKey}>
        <AuthField name="email" label="Correo" type="email" autoComplete="username" />
      </AuthForm>
      <p className="home__hint">
        <Link href="/auth/sign-in">Volver a iniciar sesión</Link>
      </p>
    </AuthCard>
  );
}
