import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the people screen. The proxy already let in only the owner (AUTH-05). */
export default function UsersLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Personas">
          <Link href="/users">Personas</Link>
          <Link href="/users/roles">Roles</Link>
          <Link href="/catalog">Catálogo</Link>
          <Link href="/customers">Clientes</Link>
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
