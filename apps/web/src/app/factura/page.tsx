import type { Metadata } from 'next';
import { SelfInvoicePortal } from '@/components/self-invoice/self-invoice-portal';
import { normalizeTicketCode } from '@/lib/self-invoice/ticket-code';
import { findTicket, invoiceTicket, requestChallenge } from './actions';

export const metadata: Metadata = {
  title: 'Factura tu compra',
  description: 'Factura tu ticket con el código impreso y tus datos fiscales.',
  robots: { index: false, follow: false },
};

interface PortalPageProps {
  searchParams: Promise<{ codigo?: string | string[] }>;
}

/**
 * The public self-invoicing portal (F2-01, ADR 0089). It needs no session: the proxy lets `/factura` through. The QR
 * of the ticket opens it with `?codigo=` filled in.
 */
export default async function SelfInvoicePage({ searchParams }: PortalPageProps) {
  const { codigo } = await searchParams;
  const typed = Array.isArray(codigo) ? codigo[0] : codigo;
  const code = typed ? normalizeTicketCode(typed) : null;
  return (
    <main className="home">
      <section className="home__card home__card--wide" aria-labelledby="portal-title">
        <h1 id="portal-title" className="home__title">
          Factura tu compra
        </h1>
        <p className="home__lead">
          Escribe el código y el total de tu ticket, y después tus datos fiscales. Recibes tu factura (PDF y XML) al momento.
        </p>
        <SelfInvoicePortal actions={{ requestChallenge, findTicket, invoiceTicket }} initialCode={code ?? ''} />
        <p className="field__hint">
          Solo pedimos los datos que el SAT exige para tu factura. Lee el <a href="/factura/aviso-de-privacidad">aviso de privacidad</a>.
        </p>
      </section>
    </main>
  );
}
