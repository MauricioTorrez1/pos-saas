import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the setup wizard and the plan page. The proxy already let in only the owner (`business.setup`, ADR 0156). */
export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Mi negocio">
          <Link href="/setup">Giro y ajustes</Link>
          <Link href="/plan">Plan</Link>
          <Link href="/dashboard">Inicio</Link>
        </nav>
        <form method="post" action="/auth/logout">
          <button type="submit" className="button button--quiet">
            Cerrar sesión
          </button>
        </form>
      </header>
      <main className="shell__main">{children}</main>
    </>
  );
}
