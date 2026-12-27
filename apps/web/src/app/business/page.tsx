import type { Metadata } from 'next';
import Link from 'next/link';
import { MODULE_LABELS, moduleRow } from '@/lib/business/business';
import type { BusinessModule } from '@/lib/business/business-api';
import { getBusinessApi } from '@/lib/server';
import { setModuleAction } from './actions';
import { Notices } from './notices';

export const metadata: Metadata = { title: 'Módulos' };
export const dynamic = 'force-dynamic';

interface ModulesPageProps {
  searchParams: Promise<{ saved?: string; failed?: string }>;
}

/**
 * The modules the owner turns on for the business (F4-19, F4-21, ADR 0158). Both are off at first, so a hardware store
 * sells as it always did.
 */
export default async function ModulesPage({ searchParams }: ModulesPageProps) {
  const params = await searchParams;
  const api = await getBusinessApi();
  const [result, plan] = await Promise.all([api.modules(), api.availableModules()]);
  const availability = plan.ok ? plan.data : null;
  return (
    <>
      <div className="shell__heading">
        <h1>Módulos</h1>
        <p>Enciende solo lo que usa tu negocio. Apagado, la caja no cambia.</p>
      </div>
      <Notices saved={params.saved} failed={params.failed} />
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          No pudimos leer los módulos. Intenta de nuevo en un momento.
        </p>
      ) : (
        <ul className="stack" aria-label="Módulos del negocio">
          {(Object.keys(MODULE_LABELS) as BusinessModule[]).map((module) => {
            const enabled = result.data[module] === true;
            const row = moduleRow(module, enabled, availability);
            return (
              <li key={module} className="panel stack" data-testid="module-row">
                <p className="panel__label">{enabled ? 'Encendido' : 'Apagado'}</p>
                <p className="panel__value">{MODULE_LABELS[module].title}</p>
                <p className="panel__detail">{MODULE_LABELS[module].detail}</p>
                {row.planNote !== null && (
                  <p className="panel__detail" data-testid="module-plan-note">
                    {row.planNote} <Link href="/plan">Ver planes</Link>
                  </p>
                )}
                {row.canToggle && (
                  <form action={setModuleAction}>
                    <input type="hidden" name="module" value={module} />
                    <input type="hidden" name="enabled" value={String(!enabled)} />
                    <button type="submit" className={enabled ? 'button button--quiet' : 'button'}>
                      {enabled ? 'Apagar' : 'Encender'} {MODULE_LABELS[module].title.split(':')[0]}
                    </button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
