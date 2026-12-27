import type { Metadata } from 'next';
import Link from 'next/link';
import { SignupForm } from '@/components/signup/signup-form';
import { uuidv7 } from '@/lib/uuid7';
import { requestSignupChallenge, signUpAction } from './actions';

export const metadata: Metadata = {
  title: 'Crea tu negocio',
  description: 'Da de alta tu negocio y empieza a vender con tu punto de venta.',
  robots: { index: false, follow: false },
};

// A new key each time the page opens, so a second click finds the same business instead of creating another.
export const dynamic = 'force-dynamic';

/**
 * The public sign-up page (F4-01, ADR 0156). It needs no session: the proxy lets `/alta` through. The owner gets an
 * e-mail to set a password and, on the first sign-in, sets up the code of their authenticator app.
 */
export default function SignupPage() {
  return (
    <main className="home">
      <section className="home__card home__card--wide" aria-labelledby="signup-title">
        <h1 id="signup-title" className="home__title">
          Crea tu negocio
        </h1>
        <p className="home__lead">Llena tus datos y los de tu negocio. Te mandamos un correo para crear tu contraseña.</p>
        <SignupForm actions={{ requestChallenge: requestSignupChallenge, signUp: signUpAction }} idempotencyKey={uuidv7()} />
        <p className="field__hint">
          ¿Ya tienes cuenta? <Link href="/auth/sign-in">Inicia sesión</Link>.
        </p>
      </section>
    </main>
  );
}
