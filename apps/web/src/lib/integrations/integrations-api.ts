import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/** What an API key may read (F4-10, ADR 0157). */
export type ApiScope = 'catalog:read' | 'stock:read' | 'sales:read';

/** The events a webhook may receive (F4-11, ADR 0157). */
export type WebhookEvent = 'sale.completed' | 'stock.changed' | 'product.updated';

/** An API key as `GET /api-keys` lists it: never the key, only its prefix. */
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** The answer to creating a key: the whole key is in `secret`, only this once. */
export interface IssuedApiKey {
  key: ApiKey;
  secret: string | null;
  replayed: boolean;
}

/** A webhook endpoint, never its signing secret. */
export interface Webhook {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  enabled: boolean;
  /** `too_many_failures` when the core turned it off by itself. */
  disabledReason: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

/** The answer to creating an endpoint or rotating its secret: the secret is shown only this once. */
export interface IssuedWebhook {
  webhook: Webhook;
  secret: string | null;
  replayed: boolean;
}

/** One line of the delivery log. */
export interface Delivery {
  id: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

/** What the panel sends to create or change an endpoint. */
export interface WebhookDraft {
  url: string;
  description: string | null;
  events: WebhookEvent[];
}

/** A client of `/api-keys` and `/webhooks` bound to one request's token. Server-side only. */
export interface IntegrationsApi {
  listKeys(): Promise<CoreResult<ApiKey[]>>;
  createKey(id: string, name: string, scopes: ApiScope[]): Promise<CoreResult<IssuedApiKey>>;
  revokeKey(id: string): Promise<CoreResult<ApiKey>>;
  listWebhooks(): Promise<CoreResult<Webhook[]>>;
  createWebhook(id: string, draft: WebhookDraft): Promise<CoreResult<IssuedWebhook>>;
  updateWebhook(id: string, draft: WebhookDraft, enabled: boolean): Promise<CoreResult<Webhook>>;
  deleteWebhook(id: string): Promise<CoreResult<null>>;
  rotateSecret(id: string): Promise<CoreResult<IssuedWebhook>>;
  sendTest(id: string): Promise<CoreResult<Delivery>>;
  deliveries(id: string): Promise<CoreResult<Delivery[]>>;
}

/**
 * Creates a client of the API keys and webhooks of the business. Only the owner holds `integration.manage`; the core
 * answers 403 to anyone else whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createIntegrationsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): IntegrationsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const webhook = (id: string) => `/webhooks/${encodeURIComponent(id)}`;
  return {
    listKeys() {
      return call<ApiKey[]>('/api-keys');
    },
    createKey(id, name, scopes) {
      return call<IssuedApiKey>('/api-keys', { method: 'POST', body: JSON.stringify({ id, name, scopes }) });
    },
    revokeKey(id) {
      return call<ApiKey>(`/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
    },
    listWebhooks() {
      return call<Webhook[]>('/webhooks');
    },
    createWebhook(id, draft) {
      return call<IssuedWebhook>('/webhooks', { method: 'POST', body: JSON.stringify({ id, ...draft }) });
    },
    updateWebhook(id, draft, enabled) {
      return call<Webhook>(webhook(id), { method: 'PUT', body: JSON.stringify({ ...draft, enabled }) });
    },
    deleteWebhook(id) {
      return call<null>(webhook(id), { method: 'DELETE' });
    },
    rotateSecret(id) {
      return call<IssuedWebhook>(`${webhook(id)}/rotate-secret`, { method: 'POST' });
    },
    sendTest(id) {
      // The core waits for the receiver (up to 15 s) before it answers.
      return call<Delivery>(`${webhook(id)}/test`, { method: 'POST', timeoutMs: 20_000 });
    },
    deliveries(id) {
      return call<Delivery[]>(`${webhook(id)}/deliveries?limit=50`);
    },
  };
}
