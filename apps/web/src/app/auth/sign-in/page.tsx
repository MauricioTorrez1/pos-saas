import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard, AuthField, AuthForm } from '@/components/auth/auth-form';
import { Brand } from '@/components/brand';
import { getConfig, getSession } from '@/lib/server';
import { signInAction } from '../actions';

export const metadata: Metadata = { title: 'Iniciar sesión' };
export const dynamic = 'force-dynamic';

/** The sign-in page of Supabase Auth (AUTH-04). With Keycloak, the realm has its own page. */
export default async function SignInPage() {
  const config = getConfig();
  if (config.auth.provider !== 'supabase') {
    redirect('/auth/login');
  }
  if (await getSession()) {
    redirect('/dashboard');
  }
  return (
    <AuthCard title="Iniciar sesión" lead="Entra con el correo y la contraseña de tu cuenta del negocio.">
      <Brand />
      <AuthForm action={signInAction} submitLabel="Entrar" turnstileSiteKey={config.auth.turnstileSiteKey}>
        <AuthField name="email" label="Correo" type="email" autoComplete="username" />
        <AuthField name="password" label="Contraseña" type="password" autoComplete="current-password" />
      </AuthForm>
      <p className="home__hint">
        <Link href="/auth/reset">¿Olvidaste tu contraseña?</Link>
      </p>
    </AuthCard>
  );
}
