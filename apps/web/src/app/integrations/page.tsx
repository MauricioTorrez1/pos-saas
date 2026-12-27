import type { Metadata } from 'next';
import { SecretForm } from '@/components/integrations/secret-form';
import { formatWhen, integrationFailureOf, integrationFailureText, SCOPES } from '@/lib/integrations/integrations';
import { getIntegrationsApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { createKeyAction, revokeKeyAction } from './actions';

export const metadata: Metadata = { title: 'Llaves de la API' };
export const dynamic = 'force-dynamic';

interface IntegrationsPageProps {
  searchParams: Promise<{ revoked?: string; failed?: string }>;
}

function scopeLabel(id: string): string {
  return SCOPES.find((scope) => scope.id === id)?.label ?? id;
}

/**
 * The API keys of the business (F4-10, ADR 0154). Another system, such as an online store, reads the catalog, the stock
 * or the sales with one; it can only read and only what its permissions say. The key is shown once.
 */
export default async function IntegrationsPage({ searchParams }: IntegrationsPageProps) {
  const params = await searchParams;
  const result = await (await getIntegrationsApi()).listKeys();

  return (
    <>
      <div className="shell__heading">
        <h1>Llaves de la API</h1>
        <p>
          Una llave deja que otro sistema, como tu tienda en línea, lea tu catálogo, tus existencias o tus ventas. Solo
          puede leer, y solo lo que le permitas. Se manda en la cabecera <code>Authorization: ApiKey …</code>; la guía está
          en <code>/api/v1/openapi.yaml</code> del servidor.
        </p>
      </div>

      {params.revoked && (
        <p className="notice notice--ok" role="status">
          Llave revocada. Desde ahora el sistema que la usaba ya no puede entrar.
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {integrationFailureText(params.failed)}
        </p>
      )}

      <section className="panel stack" aria-labelledby="new-key">
        <h2 id="new-key" className="panel__label">
          Nueva llave
        </h2>
        <SecretForm
          action={createKeyAction}
          label="Nueva llave"
          submitLabel="Crear llave"
          pendingLabel="Creando…"
          secretHint="Pega esta llave en el otro sistema:"
          requestId={uuidv7()}
        >
          <label className="field">
            <span>Nombre de la llave</span>
            <input name="name" maxLength={80} required placeholder="Tienda en línea" />
          </label>
          <fieldset className="field">
            <legend>Qué puede leer</legend>
            {SCOPES.map((scope) => (
              <label key={scope.id} className="check">
                <input type="checkbox" name="scope" value={scope.id} /> {scope.label} <code>{scope.id}</code>
              </label>
            ))}
          </fieldset>
        </SecretForm>
      </section>

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {integrationFailureText(integrationFailureOf(result.status))}
        </p>
      ) : result.data.length === 0 ? (
        <p className="panel__detail">Todavía no hay llaves.</p>
      ) : (
        <ul className="stack" aria-label="Llaves">
          {result.data.map((key) => (
            <li key={key.id} className="panel stack" data-testid="api-key-row">
              <p className="panel__label">
                <span className="mono">{key.prefix}…</span>
                {key.revokedAt ? ' · Revocada' : ''}
              </p>
              <p className="panel__value">{key.name}</p>
              <p className="panel__detail">
                {key.scopes.map(scopeLabel).join(' · ')} · Creada {formatWhen(key.createdAt)} · Último uso{' '}
                {formatWhen(key.lastUsedAt, 'nunca')}
                {key.revokedAt ? ` · Revocada ${formatWhen(key.revokedAt)}` : ''}
              </p>
              {!key.revokedAt && (
                <form action={revokeKeyAction} className="form form--inline">
                  <input type="hidden" name="id" value={key.id} />
                  <button type="submit" className="button button--quiet" aria-label={`Revocar ${key.name}`}>
                    Revocar
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
