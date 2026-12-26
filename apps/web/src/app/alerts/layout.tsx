import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the alert screens. The proxy already let in only the owner, who holds `fraud.alert.manage` (F4-09). */
export default function AlertsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Alertas">
          <Link href="/alerts">Alertas</Link>
          <Link href="/alerts/settings">Umbrales</Link>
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
