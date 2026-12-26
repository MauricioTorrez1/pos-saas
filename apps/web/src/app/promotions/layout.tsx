import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

/** Frame of the promotion screens. The proxy already let in only the owner, who holds `promotion.manage` (F3-16). */
export default function PromotionsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="shell__bar">
        <Link href="/dashboard" className="brand-link">
          <Brand />
        </Link>
        <nav className="shell__nav" aria-label="Promociones">
          <Link href="/promotions">Promociones</Link>
          <Link href="/promotions/new">Nueva promoción</Link>
          <Link href="/promotions/coupons">Cupones</Link>
          <Link href="/promotions/discrepancies">Ventas con descuento distinto</Link>
          <Link href="/catalog">Catálogo</Link>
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
