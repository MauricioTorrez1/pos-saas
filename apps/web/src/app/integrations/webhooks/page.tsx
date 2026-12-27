import type { Metadata } from 'next';
import Link from 'next/link';
import { SecretForm } from '@/components/integrations/secret-form';
import { eventLabel, EVENTS, integrationFailureOf, integrationFailureText } from '@/lib/integrations/integrations';
import { getIntegrationsApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { createWebhookAction } from '../actions';

export const metadata: Metadata = { title: 'Webhooks' };
export const dynamic = 'force-dynamic';

interface WebhooksPageProps {
  searchParams: Promise<{ deleted?: string; failed?: string }>;
}

/**
 * The webhooks of the business (F4-11, ADR 0154): addresses that get a signed notice when a sale is completed, the stock
 * changes or a product changes. The signing secret is shown once.
 */
export default async function WebhooksPage({ searchParams }: WebhooksPageProps) {
  const params = await searchParams;
  const result = await (await getIntegrationsApi()).listWebhooks();

  return (
    <>
      <div className="shell__heading">
        <h1>Webhooks</h1>
        <p>
          Un webhook avisa a otro sistema en cuanto pasa algo. Cada aviso va firmado con HMAC-SHA256 en la cabecera{' '}
          <code>Pos-Webhook-Signature</code>, con la hora en <code>Pos-Webhook-Timestamp</code>; si el otro sistema no
          responde, se reintenta cada vez más espaciado.
        </p>
      </div>

      {params.deleted && (
        <p className="notice notice--ok" role="status">
          Webhook borrado.
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {integrationFailureText(params.failed)}
        </p>
      )}

      <section className="panel stack" aria-labelledby="new-webhook">
        <h2 id="new-webhook" className="panel__label">
          Nuevo webhook
        </h2>
        <SecretForm
          action={createWebhookAction}
          label="Nuevo webhook"
          submitLabel="Guardar webhook"
          pendingLabel="Guardando…"
          secretHint="Con este secreto el otro sistema comprueba la firma:"
          requestId={uuidv7()}
        >
          <label className="field">
            <span>Dirección (https)</span>
            <input name="url" type="url" maxLength={2000} required placeholder="https://mi-tienda.example/webhooks/pos" />
          </label>
          <label className="field">
            <span>Descripción</span>
            <input name="description" maxLength={200} />
          </label>
          <fieldset className="field">
            <legend>Qué avisar</legend>
            {EVENTS.map((event) => (
              <label key={event.id} className="check">
                <input type="checkbox" name="event" value={event.id} /> {event.label} <code>{event.id}</code>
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
        <p className="panel__detail">Todavía no hay webhooks.</p>
      ) : (
        <ul className="stack" aria-label="Webhooks">
          {result.data.map((webhook) => (
            <li key={webhook.id} className="panel stack" data-testid="webhook-row">
              <p className="panel__label">
                {webhook.enabled ? 'Encendido' : webhook.disabledReason === 'too_many_failures' ? 'Apagado por fallas' : 'Apagado'}
              </p>
              <p className="panel__value mono">{webhook.url}</p>
              <p className="panel__detail">
                {webhook.description ? `${webhook.description} · ` : ''}
                {webhook.events.map(eventLabel).join(' · ')}
              </p>
              <p>
                <Link className="button button--quiet" href={`/integrations/webhooks/${webhook.id}`}>
                  Ver entregas y cambiar
                </Link>
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
