import type { Metadata } from 'next';
import { applySetupAction } from './actions';
import { businessTypeLabel, moduleLabel, MODULES, shortcutLabel, unitLabel } from '@/lib/onboarding/onboarding';
import { getOnboardingApi } from '@/lib/server';
import { BUSINESS_TYPES } from '@/lib/signup/signup';

export const metadata: Metadata = { title: 'Giro y ajustes' };
export const dynamic = 'force-dynamic';

const FAILURES: Readonly<Record<string, string>> = {
  invalid: 'Revisa el giro y el encabezado del ticket.',
  forbidden: 'Solo el dueño puede cambiar el giro del negocio.',
  unavailable: 'El servidor no respondió. Intenta de nuevo en un momento.',
};

interface SetupPageProps {
  searchParams: Promise<{ saved?: string; failed?: string }>;
}

/**
 * The setup wizard (F4-02, ADR 0156): the owner picks the type of the business and it starts with its units,
 * categories, tax, modules, register shortcuts and ticket header. Running it again replaces them without duplicating
 * anything, and never changes a minimum margin the owner already set.
 */
export default async function SetupPage({ searchParams }: SetupPageProps) {
  const params = await searchParams;
  const result = await (await getOnboardingApi()).setup();
  const setup = result.ok ? result.data : null;
  const failure = params.failed ? (FAILURES[params.failed] ?? FAILURES.unavailable) : null;

  return (
    <>
      <div className="shell__heading">
        <h1>Giro y ajustes</h1>
        <p>Elige el giro de tu negocio y arranca con sus unidades, categorías, impuestos y módulos. Lo puedes repetir cuando quieras.</p>
      </div>

      {params.saved && (
        <p className="notice notice--ok" role="status">
          Listo: tu negocio quedó configurado como {setup ? businessTypeLabel(setup.businessType).toLowerCase() : 'elegiste'}.
        </p>
      )}
      {failure && (
        <p className="notice notice--danger" role="alert">
          {failure}
        </p>
      )}
      {!result.ok && result.status !== 404 && (
        <p className="notice notice--danger" role="alert">
          No pudimos leer la configuración de tu negocio.
        </p>
      )}

      {setup && (
        <section className="panel" aria-labelledby="current-setup">
          <h2 id="current-setup">Así está hoy: {businessTypeLabel(setup.businessType)}</h2>
          <dl className="stack">
            <div>
              <dt>Unidades</dt>
              <dd>{setup.units.map(unitLabel).join(', ')}</dd>
            </div>
            <div>
              <dt>Categorías sugeridas</dt>
              <dd>{setup.categories.join(', ')}</dd>
            </div>
            <div>
              <dt>IVA de un producto nuevo</dt>
              <dd>
                {setup.taxRateBp / 100} %{setup.pricesIncludeTax ? ', incluido en el precio' : ''}
              </dd>
            </div>
            <div>
              <dt>Módulos encendidos</dt>
              <dd>{setup.effectiveModules.length === 0 ? 'Ninguno' : setup.effectiveModules.map(moduleLabel).join(', ')}</dd>
            </div>
            <div>
              <dt>Atajos sugeridos para la caja</dt>
              <dd>
                {Object.entries(setup.shortcuts)
                  .map(([action, key]) => `${shortcutLabel(action)}: ${key}`)
                  .join(' · ')}
              </dd>
            </div>
            <div>
              <dt>Encabezado del ticket</dt>
              <dd className="pre-line">{setup.ticketHeader}</dd>
            </div>
          </dl>
          {setup.modules.length > setup.effectiveModules.length && (
            <p className="field__hint">Algunos módulos que elegiste no vienen en tu plan; se encienden al cambiar de plan.</p>
          )}
        </section>
      )}

      <form className="form panel" action={applySetupAction} aria-label="Asistente por giro">
        <fieldset className="field">
          <legend>Giro del negocio</legend>
          {BUSINESS_TYPES.map((option) => (
            <label key={option.type} className="choice">
              <input type="radio" name="businessType" value={option.type} defaultChecked={setup?.businessType === option.type} required />{' '}
              <span>
                <strong>{option.label}</strong> <span className="field__hint">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="field">
          <legend>Módulos</legend>
          <label className="choice">
            <input type="checkbox" name="customModules" />{' '}
            <span>Elegir los módulos a mano (si no, se usan los del giro)</span>
          </label>
          {MODULES.map((module) => (
            <label key={module.key} className="choice">
              <input type="checkbox" name="modules" value={module.key} defaultChecked={setup?.modules.includes(module.key) ?? false} />{' '}
              <span>
                <strong>{module.label}</strong> <span className="field__hint">{module.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor="ticket-header">Encabezado del ticket</label>
          <textarea id="ticket-header" name="ticketHeader" rows={3} maxLength={400} defaultValue={setup?.ticketHeader ?? ''} />
          <span className="field__hint">Si lo dejas vacío, usamos el nombre de tu negocio, tu RFC y un mensaje de despedida.</span>
        </div>
        <div className="form__actions">
          <button type="submit" className="button">
            {setup ? 'Aplicar de nuevo' : 'Configurar mi negocio'}
          </button>
        </div>
      </form>
    </>
  );
}
