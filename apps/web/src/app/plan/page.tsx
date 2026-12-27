import type { Metadata } from 'next';
import { limitText, moduleLabel, RESOURCES, resourceLabel, usageText } from '@/lib/onboarding/onboarding';
import { getOnboardingApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Plan' };
export const dynamic = 'force-dynamic';

/**
 * The plan of the business (F4-03, ADR 0156): what it uses of each limit, the modules it has on and the plans to compare.
 * A limit only stops adding branches, registers, people or products from the panel; selling never stops.
 */
export default async function PlanPage() {
  const result = await (await getOnboardingApi()).plan();
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        No pudimos leer tu plan. Intenta de nuevo en un momento.
      </p>
    );
  }
  const plan = result.data;
  const exceeded = RESOURCES.filter((resource) => plan.usage[resource].exceeded);

  return (
    <>
      <div className="shell__heading">
        <h1>Plan {plan.name}</h1>
        <p>Tu plan define cuántas sucursales, cajas, personas y productos puedes agregar. Las ventas nunca se detienen por el plan.</p>
      </div>

      {exceeded.length > 0 && (
        <p className="notice" role="status">
          Tienes más {exceeded.map((resource) => resourceLabel(resource, 2)).join(' y ')} de las que permite tu plan. Todo sigue
          vendiendo; solo no podrás agregar más hasta cambiar de plan.
        </p>
      )}

      <section className="panel" aria-labelledby="usage-title">
        <h2 id="usage-title">Lo que usas</h2>
        <ul className="stack">
          {RESOURCES.map((resource) => (
            <li key={resource}>{usageText(resource, plan.usage[resource])}</li>
          ))}
        </ul>
        <p>Módulos encendidos: {plan.modules.length === 0 ? 'ninguno' : plan.modules.map(moduleLabel).join(', ')}.</p>
      </section>

      <section className="panel" aria-labelledby="catalog-title">
        <h2 id="catalog-title">Planes</h2>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                {RESOURCES.map((resource) => (
                  <th key={resource} scope="col">
                    {resourceLabel(resource, 2)}
                  </th>
                ))}
                <th scope="col">Módulos</th>
              </tr>
            </thead>
            <tbody>
              {plan.catalog.map((entry) => (
                <tr key={entry.code} aria-current={entry.code === plan.plan ? 'true' : undefined}>
                  <th scope="row">
                    {entry.name}
                    {entry.code === plan.plan ? ' (el tuyo)' : ''}
                  </th>
                  {RESOURCES.map((resource) => (
                    <td key={resource}>{limitText(resource, entry.limits[resource])}</td>
                  ))}
                  <td>{entry.modules.map(moduleLabel).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="field__hint">El cambio de plan y su cobro llegan pronto. Mientras, escríbenos para cambiarlo.</p>
      </section>
    </>
  );
}
