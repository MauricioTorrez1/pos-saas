/**
 * The API keys and webhooks of the core (`/api-keys`, `/webhooks`, F4-10 and F4-11), in memory, for the Playwright
 * tests. It keeps the contract the panel relies on: only the owner (403 otherwise), the key and the secret come back
 * once, an id already used answers the same thing without the secret, a webhook needs https, and the test event is
 * answered with its delivery. Signatures, SSRF and retries are the core's own, tested by WebhookDeliveryTest.
 */
import type { CoreContext } from './fake-core.ts';
import type { IncomingMessage } from 'node:http';

interface StoredKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface StoredWebhook {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  disabledReason: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

interface StoredDelivery {
  id: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

const NOW = '2026-12-26T16:00:00Z';
let keys: StoredKey[] = [];
let webhooks: StoredWebhook[] = [];
let deliveries = new Map<string, StoredDelivery[]>();
let issued = 0;

/** Back to a business with no keys and no webhooks. */
export function resetIntegrations(): void {
  keys = [];
  webhooks = [];
  deliveries = new Map();
  issued = 0;
}

function nextSecret(prefix: string): string {
  issued += 1;
  return `${prefix}${String(issued).padStart(8, '0')}fakeSecretOnlyForTheBrowserTests`;
}

async function bodyOf(context: CoreContext): Promise<Record<string, unknown>> {
  return JSON.parse((await context.readBody()) || '{}') as Record<string, unknown>;
}

async function createKey(context: CoreContext): Promise<void> {
  const body = await bodyOf(context);
  const existing = keys.find((key) => key.id === body.id);
  if (existing) {
    context.send(200, { key: existing, secret: null, replayed: true });
    return;
  }
  const scopes = Array.isArray(body.scopes) ? body.scopes.map(String) : [];
  if (typeof body.id !== 'string' || typeof body.name !== 'string' || body.name.trim() === '' || scopes.length === 0) {
    context.send(422, { code: 'invalid_request' });
    return;
  }
  const secret = nextSecret('posk_0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b00_');
  const key = { id: body.id, name: body.name, prefix: `posk_${secret.slice(-34, -26)}`, scopes, createdAt: NOW, lastUsedAt: null, revokedAt: null };
  keys.push(key);
  context.send(201, { key, secret, replayed: false });
}

async function createWebhook(context: CoreContext): Promise<void> {
  const body = await bodyOf(context);
  const existing = webhooks.find((webhook) => webhook.id === body.id);
  if (existing) {
    context.send(200, { webhook: existing, secret: null, replayed: true });
    return;
  }
  const events = Array.isArray(body.events) ? body.events.map(String) : [];
  if (typeof body.id !== 'string' || typeof body.url !== 'string' || !body.url.startsWith('https://') || events.length === 0) {
    context.send(422, { code: 'invalid_request' });
    return;
  }
  const webhook = { id: body.id, url: body.url, description: (body.description as string | null) ?? null, events, enabled: true,
    disabledReason: null, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW };
  webhooks.push(webhook);
  context.send(201, { webhook, secret: nextSecret('whsec_'), replayed: false });
}

async function updateWebhook(context: CoreContext, webhook: StoredWebhook): Promise<void> {
  const body = await bodyOf(context);
  if (typeof body.url !== 'string' || !body.url.startsWith('https://')) {
    context.send(422, { code: 'invalid_request' });
    return;
  }
  webhook.url = body.url;
  webhook.description = (body.description as string | null) ?? null;
  webhook.events = Array.isArray(body.events) ? body.events.map(String) : webhook.events;
  webhook.enabled = body.enabled === true;
  webhook.disabledReason = webhook.enabled ? null : webhook.disabledReason;
  context.send(200, webhook);
}

function sendTest(context: CoreContext, webhook: StoredWebhook): void {
  // A receiver whose address mentions «falla» answers 500, so the test can see a failed delivery.
  const failing = webhook.url.includes('falla');
  const list = deliveries.get(webhook.id) ?? [];
  const delivery = { id: `0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4d${String(list.length + 1).padStart(2, '0')}`,
    eventId: `0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4e${String(list.length + 1).padStart(2, '0')}`, eventType: 'webhook.test',
    status: failing ? 'pending' : 'succeeded', attempts: 1, lastStatusCode: failing ? 500 : 204,
    lastError: failing ? 'http_500' : null, lastAttemptAt: NOW, nextAttemptAt: failing ? '2026-12-26T16:00:30Z' : null,
    deliveredAt: failing ? null : NOW, createdAt: NOW };
  deliveries.set(webhook.id, [delivery, ...list]);
  context.send(200, delivery);
}

/**
 * Serves `/api-keys`, `/api-keys/{id}/revoke`, `/webhooks` and `/webhooks/{id}[/rotate-secret|/test|/deliveries]`.
 *
 * @returns `true` if it handled the request.
 */
export async function handleIntegrations(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const path = url.pathname;
  if (path !== '/api-keys' && !path.startsWith('/api-keys/') && path !== '/webhooks' && !path.startsWith('/webhooks/')) {
    return false;
  }
  if (context.role !== 'owner') {
    context.send(context.role === null ? 401 : 403, { detail: 'Forbidden' });
    return true;
  }
  const revoke = /^\/api-keys\/([0-9a-f-]{36})\/revoke$/.exec(path);
  const one = /^\/webhooks\/([0-9a-f-]{36})(\/rotate-secret|\/test|\/deliveries)?$/.exec(path);
  const webhook = one ? webhooks.find((candidate) => candidate.id === one[1]) : undefined;
  if (path === '/api-keys' && request.method === 'GET') {
    context.send(200, keys);
  } else if (path === '/api-keys' && request.method === 'POST') {
    await createKey(context);
  } else if (revoke && request.method === 'POST') {
    const key = keys.find((candidate) => candidate.id === revoke[1]);
    if (key) {
      key.revokedAt ??= NOW;
    }
    context.send(key ? 200 : 404, key ?? { code: 'not_found' });
  } else if (path === '/webhooks' && request.method === 'GET') {
    context.send(200, webhooks);
  } else if (path === '/webhooks' && request.method === 'POST') {
    await createWebhook(context);
  } else if (!one || !webhook) {
    context.send(404, { code: 'not_found' });
  } else if (one[2] === undefined && request.method === 'PUT') {
    await updateWebhook(context, webhook);
  } else if (one[2] === undefined && request.method === 'DELETE') {
    webhooks = webhooks.filter((candidate) => candidate !== webhook);
    context.send(204);
  } else if (one[2] === '/rotate-secret' && request.method === 'POST') {
    context.send(200, { webhook, secret: nextSecret('whsec_'), replayed: false });
  } else if (one[2] === '/test' && request.method === 'POST') {
    sendTest(context, webhook);
  } else if (one[2] === '/deliveries' && request.method === 'GET') {
    context.send(200, deliveries.get(webhook.id) ?? []);
  } else {
    context.send(404, { code: 'not_found' });
  }
  return true;
}
