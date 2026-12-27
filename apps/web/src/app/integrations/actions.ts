'use server';

import { redirect } from 'next/navigation';
import { integrationFailureOf, integrationFailureText, readKeyForm, readWebhookForm } from '@/lib/integrations/integrations';
import { getIntegrationsApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a form that issues a secret shows: the secret, once, or why there is none. */
export interface SecretState {
  secret: string | null;
  error: string | null;
}

function idOf(form: FormData, field = 'id'): string | null {
  const id = String(form.get(field) ?? '');
  return UUID.test(id) ? id : null;
}

/**
 * Reads the request id the form carries, so that pressing the button twice creates one thing (idempotency).
 *
 * @param form - The form, with a hidden `requestId` the page generated.
 * @returns That id, or a new UUIDv7 when it is missing.
 */
function requestIdOf(form: FormData): string {
  return idOf(form, 'requestId') ?? uuidv7();
}

/**
 * Creates an API key. The key comes back in the state, never in a URL, and the core keeps only its hash.
 *
 * @param _previous - The state of the last submission.
 * @param form - `requestId`, `name` and one `scope` per checked box.
 * @returns The whole key to copy now, or the reason it was not created.
 */
export async function createKeyAction(_previous: SecretState, form: FormData): Promise<SecretState> {
  const key = readKeyForm(form);
  if (key === null) {
    return { secret: null, error: 'Ponle un nombre (hasta 80 letras) y elige al menos un permiso.' };
  }
  const result = await (await getIntegrationsApi()).createKey(requestIdOf(form), key.name, key.scopes);
  if (!result.ok) {
    return { secret: null, error: integrationFailureText(integrationFailureOf(result.status)) };
  }
  if (result.data.secret === null) {
    return { secret: null, error: 'Esa llave ya se creó y su valor solo se mostró la primera vez. Si no lo guardaste, revócala y crea otra.' };
  }
  return { secret: result.data.secret, error: null };
}

/**
 * Revokes an API key: from then on the core answers 401 to it.
 *
 * @param form - `id`.
 */
export async function revokeKeyAction(form: FormData): Promise<void> {
  const id = idOf(form);
  if (id === null) {
    redirect('/integrations?failed=invalid');
  }
  const result = await (await getIntegrationsApi()).revokeKey(id);
  redirect(result.ok ? '/integrations?revoked=1' : `/integrations?failed=${integrationFailureOf(result.status)}`);
}

/**
 * Registers a webhook endpoint. Its signing secret comes back in the state, only this once.
 *
 * @param _previous - The state of the last submission.
 * @param form - `requestId`, `url`, `description` and one `event` per checked box.
 * @returns The secret to copy now, or the reason the endpoint was not saved.
 */
export async function createWebhookAction(_previous: SecretState, form: FormData): Promise<SecretState> {
  const draft = readWebhookForm(form);
  if (draft === null) {
    return { secret: null, error: integrationFailureText('invalid') };
  }
  const result = await (await getIntegrationsApi()).createWebhook(requestIdOf(form), draft);
  if (!result.ok) {
    return { secret: null, error: integrationFailureText(integrationFailureOf(result.status)) };
  }
  if (result.data.secret === null) {
    return { secret: null, error: 'Ese webhook ya se guardó. Si no copiaste su secreto, ábrelo y genera uno nuevo.' };
  }
  return { secret: result.data.secret, error: null };
}

/**
 * Saves the address, events and on/off switch of an endpoint. Turning it on again clears its failure count.
 *
 * @param form - `id`, `url`, `description`, `event` boxes and `enabled`.
 */
export async function updateWebhookAction(form: FormData): Promise<void> {
  const id = idOf(form);
  const draft = readWebhookForm(form);
  if (id === null || draft === null) {
    redirect(id === null ? '/integrations/webhooks?failed=invalid' : `/integrations/webhooks/${id}?failed=invalid`);
  }
  const result = await (await getIntegrationsApi()).updateWebhook(id, draft, form.get('enabled') === 'on');
  redirect(result.ok ? `/integrations/webhooks/${id}?saved=1` : `/integrations/webhooks/${id}?failed=${integrationFailureOf(result.status)}`);
}

/**
 * Deletes an endpoint; what was still waiting to be delivered to it is given up.
 *
 * @param form - `id`.
 */
export async function deleteWebhookAction(form: FormData): Promise<void> {
  const id = idOf(form);
  if (id === null) {
    redirect('/integrations/webhooks?failed=invalid');
  }
  const result = await (await getIntegrationsApi()).deleteWebhook(id);
  redirect(result.ok ? '/integrations/webhooks?deleted=1' : `/integrations/webhooks/${id}?failed=${integrationFailureOf(result.status)}`);
}

/**
 * Replaces the signing secret of an endpoint; the old one stops working at once.
 *
 * @param _previous - The state of the last submission.
 * @param form - `id`.
 * @returns The new secret to copy now, or the reason it was not replaced.
 */
export async function rotateSecretAction(_previous: SecretState, form: FormData): Promise<SecretState> {
  const id = idOf(form);
  if (id === null) {
    return { secret: null, error: integrationFailureText('invalid') };
  }
  const result = await (await getIntegrationsApi()).rotateSecret(id);
  return result.ok && result.data.secret !== null
    ? { secret: result.data.secret, error: null }
    : { secret: null, error: integrationFailureText(result.ok ? 'unknown' : integrationFailureOf(result.status)) };
}

/**
 * Sends a signed test event to an endpoint right away and shows how it went in its delivery log.
 *
 * @param form - `id`.
 */
export async function sendTestAction(form: FormData): Promise<void> {
  const id = idOf(form);
  if (id === null) {
    redirect('/integrations/webhooks?failed=invalid');
  }
  const result = await (await getIntegrationsApi()).sendTest(id);
  if (!result.ok) {
    redirect(`/integrations/webhooks/${id}?failed=${integrationFailureOf(result.status)}`);
  }
  redirect(`/integrations/webhooks/${id}?tested=${result.data.status === 'succeeded' ? 'ok' : 'failed'}`);
}
