import type { Metadata } from 'next';
import { RepairStatusLookup } from '@/components/repair-status/repair-status-lookup';
import { normalizeRepairFolio } from '@/lib/repair-status/repair-status';
import { findRepairStatus, requestRepairChallenge } from './actions';

export const metadata: Metadata = {
  title: 'Consulta tu reparación',
  description: 'Consulta el estado de tu reparación con el folio de tu comprobante y tu teléfono.',
  robots: { index: false, follow: false },
};

interface RepairPageProps {
  searchParams: Promise<{ folio?: string | string[] }>;
}

/**
 * The public status page of a repair (F2-24, ADR 0137). It needs no session: the proxy lets `/reparacion` through. A
 * link may carry `?folio=`; the phone is always typed.
 */
export default async function RepairStatusPage({ searchParams }: RepairPageProps) {
  const { folio } = await searchParams;
  const typed = Array.isArray(folio) ? folio[0] : folio;
  const initialFolio = typed ? normalizeRepairFolio(typed) : null;
  return (
    <main className="home">
      <section className="home__card home__card--wide" aria-labelledby="repair-title">
        <h1 id="repair-title" className="home__title">
          Consulta tu reparación
        </h1>
        <p className="home__lead">Escribe el folio de tu comprobante y tu teléfono para ver cómo va tu equipo.</p>
        <RepairStatusLookup
          actions={{ requestChallenge: requestRepairChallenge, findStatus: findRepairStatus }}
          initialFolio={initialFolio ?? ''}
        />
        <p className="field__hint">Solo mostramos el estado y sus fechas. Para el presupuesto o cualquier duda, comunícate con la tienda.</p>
      </section>
    </main>
  );
}
