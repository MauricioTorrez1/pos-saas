import type { ApiScope, Delivery, WebhookDraft, WebhookEvent } from './integrations-api';

/** The scopes of an API key, in the order the form shows them. */
export const SCOPES: readonly { id: ApiScope; label: string }[] = [
  { id: 'catalog:read', label: 'Catálogo y precios' },
  { id: 'stock:read', label: 'Existencias' },
  { id: 'sales:read', label: 'Ventas' },
];

/** The events of a webhook, in the order the form shows them. */
export const EVENTS: readonly { id: WebhookEvent; label: string }[] = [
  { id: 'sale.completed', label: 'Venta cobrada' },
  { id: 'stock.changed', label: 'Cambio de existencia (entrada, ajuste o merma)' },
  { id: 'product.updated', label: 'Producto dado de alta, cambiado o dado de baja' },
];

/** What went wrong with a call, as the screens say it. */
export type IntegrationFailure = 'forbidden' | 'not_found' | 'id_taken' | 'invalid' | 'unavailable' | 'unknown';

const FAILURE_TEXT: Readonly<Record<IntegrationFailure, string>> = {
  forbidden: 'Solo el dueño puede manejar las llaves de la API y los webhooks.',
  not_found: 'No encontramos esa llave o ese webhook.',
  id_taken: 'Esa petición ya se usó para otra cosa. Recarga la página e intenta de nuevo.',
  invalid: 'Revisa los datos: la dirección debe empezar con https:// y apuntar a un servidor público, y hay que elegir al menos una opción.',
  unavailable: 'El servidor no respondió. Intenta de nuevo en un momento.',
  unknown: 'Algo salió mal. Intenta de nuevo.',
};

const MAX_NAME = 80;
const MAX_DESCRIPTION = 200;
const MAX_URL = 2000;

/**
 * Maps the HTTP status of a failed call to what the screen says.
 *
 * @param status - The status, `0` when the core did not answer.
 * @returns The failure.
 */
export function integrationFailureOf(status: number): IntegrationFailure {
  switch (status) {
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'id_taken';
    case 400:
    case 422:
      return 'invalid';
    case 0:
    case 502:
    case 503:
    case 504:
      return 'unavailable';
    default:
      return 'unknown';
  }
}

/**
 * Says a failure in plain Spanish.
 *
 * @param failure - The failure, or any text from a URL, which falls back to the generic message.
 * @returns The message.
 */
export function integrationFailureText(failure: string): string {
  return FAILURE_TEXT[failure as IntegrationFailure] ?? FAILURE_TEXT.unknown;
}

function picked<T extends string>(form: FormData, field: string, allowed: readonly { id: T }[]): T[] {
  const chosen = new Set(form.getAll(field).map(String));
  return allowed.filter((option) => chosen.has(option.id)).map((option) => option.id);
}

/**
 * Reads the form of a new API key.
 *
 * @param form - `name` and one `scope` per checked box.
 * @returns The trimmed name and the scopes, or `null` when the core would refuse them.
 */
export function readKeyForm(form: FormData): { name: string; scopes: ApiScope[] } | null {
  const name = String(form.get('name') ?? '').trim();
  const scopes = picked(form, 'scope', SCOPES);
  return name.length === 0 || name.length > MAX_NAME || scopes.length === 0 ? null : { name, scopes };
}

/**
 * Reads the form of a webhook. The panel only checks the shape; the core checks that the host is public.
 *
 * @param form - `url`, `description` and one `event` per checked box.
 * @returns The endpoint, or `null` when the core would refuse it.
 */
export function readWebhookForm(form: FormData): WebhookDraft | null {
  const url = String(form.get('url') ?? '').trim();
  const description = String(form.get('description') ?? '').trim();
  const events = picked(form, 'event', EVENTS);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || url.length > MAX_URL || parsed.username || parsed.password || events.length === 0
    || description.length > MAX_DESCRIPTION) {
    return null;
  }
  return { url, description: description || null, events };
}

/**
 * Names an event for the screen.
 *
 * @param id - Such as `sale.completed`.
 * @returns Its label, or the id itself for the test event and anything new.
 */
export function eventLabel(id: string): string {
  if (id === 'webhook.test') {
    return 'Evento de prueba';
  }
  return EVENTS.find((event) => event.id === id)?.label ?? id;
}

/**
 * Says how a delivery went, in plain Spanish.
 *
 * @param delivery - A line of the log.
 * @returns Such as «Entregado (200)» or «Reintentará: el servidor respondió 500».
 */
export function deliveryOutcome(delivery: Pick<Delivery, 'status' | 'lastStatusCode' | 'lastError' | 'attempts'>): string {
  const reason = delivery.lastStatusCode !== null
    ? `el servidor respondió ${delivery.lastStatusCode}`
    : ERROR_TEXT[delivery.lastError ?? ''] ?? 'sin respuesta';
  switch (delivery.status) {
    case 'succeeded':
      return `Entregado (${delivery.lastStatusCode ?? 200})`;
    case 'pending':
      return delivery.attempts === 0 ? 'En espera' : `Reintentará: ${reason}`;
    default:
      return `Falló: ${reason}`;
  }
}

const ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: 'no respondió a tiempo',
  connection_failed: 'no se pudo conectar',
  blocked_address: 'la dirección apunta a una red privada',
  endpoint_disabled: 'el webhook está apagado',
  endpoint_removed: 'el webhook se borró',
  signing_failed: 'no se pudo firmar; rota el secreto',
};

/**
 * Shows an instant in the business's time zone.
 *
 * @param iso - An ISO-8601 instant, or `null`.
 * @param empty - What to show when there is none.
 * @returns Such as «26/12/2026, 10:15».
 */
export function formatWhen(iso: string | null, empty = '—'): string {
  if (iso === null) {
    return empty;
  }
  return new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' });
}
