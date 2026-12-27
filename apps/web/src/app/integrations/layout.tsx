import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the integration screens. The proxy already let in only the owner, who holds `integration.manage` (ADR 0154). */
export default function IntegrationsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Integraciones">
          <Link href="/integrations">Llaves de la API</Link>
          <Link href="/integrations/webhooks">Webhooks</Link>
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
