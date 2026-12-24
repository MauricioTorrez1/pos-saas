import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the «Análisis» screen. The proxy already let in only the owner, the only one who reads it. */
export default function AnalyticsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Análisis">
          <Link href="/dashboard">Inicio</Link>
          <Link href="/catalog">Catálogo</Link>
          <Link href="/analytics">Análisis</Link>
        </nav>
        <form method="post" action="/auth/logout">
          <button type="submit" className="button button--quiet">
            Cerrar sesión
          </button>
        </form>
      </header>
      <main className="shell__main shell__main--wide">{children}</main>
    </>
  );
}
