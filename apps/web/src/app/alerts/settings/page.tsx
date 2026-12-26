import type { Metadata } from 'next';
import { failureOf, failureText, NUMBER_FIELDS, SWITCH_FIELDS } from '@/lib/alerts/alerts';
import { getAlertsApi } from '@/lib/server';
import { saveSettingsAction } from '../actions';

export const metadata: Metadata = { title: 'Umbrales de alertas' };
export const dynamic = 'force-dynamic';

interface SettingsPageProps {
  searchParams: Promise<{ saved?: string; invalid?: string; failed?: string }>;
}

/**
 * The thresholds of the fraud alerts (F4-09): which rules run, how unusual something must be to fire, at most how many
 * new alerts a day, and whether they also arrive by e-mail.
 */
export default async function AlertSettingsPage({ searchParams }: SettingsPageProps) {
  const query = await searchParams;
  const result = await (await getAlertsApi()).settings();
  const invalid = NUMBER_FIELDS.find((field) => field.name === query.invalid);

  return (
    <>
      <div className="shell__heading">
        <h1>Umbrales de alertas</h1>
        <p>
          Los valores de fábrica sirven para casi cualquier tlapalería. Súbelos si recibes alertas que no te sirven, bájalos si
          quieres enterarte antes.
        </p>
      </div>
      {query.saved && (
        <p className="notice notice--ok" role="status">
          Umbrales guardados. Se usan desde la siguiente revisión.
        </p>
      )}
      {invalid && (
        <p className="notice notice--danger" role="alert">
          {`${invalid.label}: escribe un número entero entre ${invalid.min} y ${invalid.max}.`}
        </p>
      )}
      {query.failed && (
        <p className="notice notice--danger" role="alert">
          {failureText(query.failed)}
        </p>
      )}
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : (
        <form action={saveSettingsAction} className="panel stack">
          {SWITCH_FIELDS.map(({ name, label }) => (
            <label key={name} className="field">
              <input type="checkbox" name={name} defaultChecked={Boolean(result.data[name])} /> <span>{label}</span>
            </label>
          ))}
          {NUMBER_FIELDS.map(({ name, label, min, max, pesos }) => (
            <label key={name} className="field">
              <span>{label}</span>
              <input
                type="number"
                name={name}
                min={min}
                max={max}
                step={1}
                required
                defaultValue={pesos ? Math.round(Number(result.data[name]) / 100) : Number(result.data[name])}
              />
            </label>
          ))}
          <p>
            <button type="submit" className="button">
              Guardar umbrales
            </button>
          </p>
        </form>
      )}
    </>
  );
}
