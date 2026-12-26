import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the branch screens. The proxy already let in only the owner and the manager, who hold `report.view` (F4-05). */
export default function BranchesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Sucursales">
          <Link href="/branches">Sucursales</Link>
          <Link href="/branches/stock">Existencias</Link>
          <Link href="/branches/summary">Resumen</Link>
          <Link href="/branches/transfers">Traspasos</Link>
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
