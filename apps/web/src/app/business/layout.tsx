import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the module screens. The proxy already let in only the owner (ADR 0158). */
export default function BusinessLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Módulos">
          <Link href="/business">Módulos</Link>
          <Link href="/business/tables">Mesas</Link>
          <Link href="/business/controlled-sales">Ventas con receta</Link>
          <Link href="/dashboard">Inicio</Link>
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
