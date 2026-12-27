import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SecretForm } from '@/components/integrations/secret-form';
import { deliveryOutcome, eventLabel, EVENTS, formatWhen, integrationFailureOf, integrationFailureText } from '@/lib/integrations/integrations';
import { getIntegrationsApi } from '@/lib/server';
import { deleteWebhookAction, rotateSecretAction, sendTestAction, updateWebhookAction } from '../../actions';

export const metadata: Metadata = { title: 'Webhook' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface WebhookPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; tested?: string; failed?: string }>;
}

/**
 * One webhook: its settings, a signed test event, a new secret and the log of its last 50 deliveries (F4-11, ADR 0154).
 */
export default async function WebhookPage({ params, searchParams }: WebhookPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) {
    notFound();
  }
  const api = await getIntegrationsApi();
  const [webhooks, deliveries] = await Promise.all([api.listWebhooks(), api.deliveries(id)]);
  if (!webhooks.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {integrationFailureText(integrationFailureOf(webhooks.status))}
      </p>
    );
  }
  const webhook = webhooks.data.find((candidate) => candidate.id === id);
  if (webhook === undefined) {
    notFound();
  }

  return (
    <>
      <div className="shell__heading">
        <h1>Webhook</h1>
        <p className="mono">{webhook.url}</p>
        <p>
          <Link href="/integrations/webhooks">Volver a los webhooks</Link>
        </p>
      </div>

      {query.saved && (
        <p className="notice notice--ok" role="status">
          Cambios guardados.
        </p>
      )}
      {query.tested === 'ok' && (
        <p className="notice notice--ok" role="status">
          El evento de prueba llegó.
        </p>
      )}
      {query.tested === 'failed' && (
        <p className="notice notice--danger" role="alert">
          El evento de prueba no llegó. Revisa la última entrega abajo.
        </p>
      )}
      {query.failed && (
        <p className="notice notice--danger" role="alert">
          {integrationFailureText(query.failed)}
        </p>
      )}
      {!webhook.enabled && webhook.disabledReason === 'too_many_failures' && (
        <p className="notice notice--danger" role="alert">
          Se apagó solo porque falló {webhook.consecutiveFailures} veces seguidas. Cuando el otro sistema funcione, enciéndelo
          otra vez.
        </p>
      )}

      <section className="panel stack" aria-labelledby="settings">
        <h2 id="settings" className="panel__label">
          Ajustes
        </h2>
        <form action={updateWebhookAction} className="form" aria-label="Ajustes del webhook">
          <input type="hidden" name="id" value={webhook.id} />
          <label className="field">
            <span>Dirección (https)</span>
            <input name="url" type="url" maxLength={2000} required defaultValue={webhook.url} />
          </label>
          <label className="field">
            <span>Descripción</span>
            <input name="description" maxLength={200} defaultValue={webhook.description ?? ''} />
          </label>
          <fieldset className="field">
            <legend>Qué avisar</legend>
            {EVENTS.map((event) => (
              <label key={event.id} className="check">
                <input type="checkbox" name="event" value={event.id} defaultChecked={webhook.events.includes(event.id)} /> {event.label}
              </label>
            ))}
          </fieldset>
          <label className="check">
            <input type="checkbox" name="enabled" defaultChecked={webhook.enabled} /> Encendido
          </label>
          <button type="submit" className="button">
            Guardar cambios
          </button>
        </form>
        <form action={sendTestAction} className="form form--inline">
          <input type="hidden" name="id" value={webhook.id} />
          <button type="submit" className="button button--quiet">
            Enviar evento de prueba
          </button>
        </form>
        <SecretForm
          action={rotateSecretAction}
          label="Nuevo secreto"
          submitLabel="Generar un secreto nuevo"
          pendingLabel="Generando…"
          secretHint="El secreto anterior dejó de servir. El nuevo es:"
        >
          <input type="hidden" name="id" value={webhook.id} />
        </SecretForm>
        <form action={deleteWebhookAction} className="form form--inline">
          <input type="hidden" name="id" value={webhook.id} />
          <button type="submit" className="button button--quiet">
            Borrar webhook
          </button>
        </form>
      </section>

      <section className="panel stack" aria-labelledby="deliveries">
        <h2 id="deliveries" className="panel__label">
          Últimas entregas
        </h2>
        {!deliveries.ok ? (
          <p className="notice notice--danger" role="alert">
            {integrationFailureText(integrationFailureOf(deliveries.status))}
          </p>
        ) : deliveries.data.length === 0 ? (
          <p className="panel__detail">Todavía no se ha enviado nada.</p>
        ) : (
          <table className="table" aria-label="Entregas">
            <thead>
              <tr>
                <th scope="col">Evento</th>
                <th scope="col">Resultado</th>
                <th scope="col">Intentos</th>
                <th scope="col">Último intento</th>
                <th scope="col">Siguiente intento</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.data.map((delivery) => (
                <tr key={delivery.id} data-testid="delivery-row">
                  <td>{eventLabel(delivery.eventType)}</td>
                  <td>{deliveryOutcome(delivery)}</td>
                  <td>{delivery.attempts}</td>
                  <td>{formatWhen(delivery.lastAttemptAt)}</td>
                  <td>{formatWhen(delivery.nextAttemptAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
