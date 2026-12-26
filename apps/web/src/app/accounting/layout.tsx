import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the accounting screens. The proxy already let in only the owner, who holds `accounting.manage` (ADR 0150). */
export default function AccountingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Contabilidad">
          <Link href="/accounting">Pólizas</Link>
          <Link href="/accounting/trial-balance">Balanza</Link>
          <Link href="/accounting/income-statement">Estado de resultados</Link>
          <Link href="/accounting/vat">IVA</Link>
          <Link href="/accounting/accounts">Catálogo de cuentas</Link>
          <Link href="/accounting/export">Exportar</Link>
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
