import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { callPublicCore, type PortalResult, type SolvedChallenge } from '@/lib/self-invoice/portal-api';

/** The states of a repair order (ADR 0132), as the core names them. */
export type RepairStatusCode =
  | 'received'
  | 'diagnosing'
  | 'quoted'
  | 'in_repair'
  | 'waiting_part'
  | 'ready'
  | 'delivered'
  | 'returned'
  | 'cancelled';

/** What the status page shows of an order (core `RepairStatusView`): the state and its dates, nothing personal. */
export interface RepairStatus {
  folio: string;
  status: RepairStatusCode;
  receivedAt: string;
  updatedAt: string;
  history: { status: RepairStatusCode; changedAt: string }[];
  warrantyUntil: string | null;
}

const FOLIO = /^[A-Z0-9]{4}-R[A-Z0-9]{2}-[0-9]{5}$/u;
const FOLIO_WITHOUT_DASHES = /^[A-Z0-9]{4}R[A-Z0-9]{2}[0-9]{5}$/u;
const MAX_TYPED_LENGTH = 40;

/**
 * Puts a typed folio in the printed form (`TLAP-RC1-00001`, ADR 0132): capitals, no spaces, and the two dashes even if
 * the customer left them out. The core does the same; this only spares a request for a folio that cannot be one.
 *
 * @param typed the folio as typed
 * @returns the folio, or `null` when it cannot be one
 */
export function normalizeRepairFolio(typed: string): string | null {
  if (typed.length > MAX_TYPED_LENGTH) {
    return null;
  }
  const folio = typed.replace(/\s/gu, '').toUpperCase();
  if (FOLIO.test(folio)) {
    return folio;
  }
  if (FOLIO_WITHOUT_DASHES.test(folio)) {
    return `${folio.slice(0, 4)}-${folio.slice(4, 7)}-${folio.slice(7)}`;
  }
  return null;
}

/**
 * The digits of a typed phone, from 10 to 15 of them (`+52 55 1234 5678` keeps its country code; the core compares the
 * last ten).
 *
 * @param typed the phone as typed
 * @returns the digits, or `null` when they cannot be a phone
 */
export function phoneDigits(typed: string): string | null {
  if (typed.length > MAX_TYPED_LENGTH) {
    return null;
  }
  const digits = typed.replace(/\D/gu, '');
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/**
 * Asks the core for a bot challenge for the status page.
 *
 * @param coreApiUrl the address of the core
 * @param fetcher HTTP client; tests pass a fake
 */
export function fetchRepairChallenge(coreApiUrl: URL, fetcher: typeof fetch = fetch): Promise<PortalResult<Challenge>> {
  return callPublicCore<Challenge>(coreApiUrl, '/public/repair-status/challenge', { method: 'GET' }, fetcher);
}

/**
 * Finds the state of the order of a folio and a phone.
 *
 * @param coreApiUrl the address of the core
 * @param folio the normalized folio
 * @param phone the digits of the phone
 * @param solved the solved challenge
 * @param fetcher HTTP client; tests pass a fake
 */
export function lookupRepairStatus(
  coreApiUrl: URL,
  folio: string,
  phone: string,
  solved: SolvedChallenge,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<RepairStatus>> {
  return callPublicCore<RepairStatus>(
    coreApiUrl,
    '/public/repair-status/lookup',
    { method: 'POST', body: JSON.stringify({ folio, phone, ...solved }) },
    fetcher,
  );
}

const STATUS_LABELS: Readonly<Record<RepairStatusCode, string>> = {
  received: 'Recibido',
  diagnosing: 'En diagnóstico',
  quoted: 'Cotizado',
  in_repair: 'En reparación',
  waiting_part: 'Esperando refacción',
  ready: 'Listo para recoger',
  delivered: 'Entregado',
  returned: 'Devuelto sin reparar',
  cancelled: 'Cancelado',
};

const STATUS_HINTS: Readonly<Record<RepairStatusCode, string>> = {
  received: 'Recibimos tu equipo. Pronto empezamos a revisarlo.',
  diagnosing: 'Estamos revisando tu equipo para saber qué tiene.',
  quoted: 'Ya tenemos el presupuesto. Comunícate con la tienda para aprobarlo.',
  in_repair: 'Estamos reparando tu equipo.',
  waiting_part: 'Estamos esperando una refacción para terminar.',
  ready: 'Tu equipo está listo. Pasa a recogerlo con tu comprobante.',
  delivered: 'Ya recogiste tu equipo.',
  returned: 'Tu equipo se devolvió sin reparar.',
  cancelled: 'La orden se canceló. Si tienes dudas, comunícate con la tienda.',
};

/**
 * The name of a state in Spanish, as the register shows it.
 *
 * @param status the state
 * @returns its label
 */
export function statusLabel(status: RepairStatusCode): string {
  return STATUS_LABELS[status] ?? status;
}

/**
 * What a state means for the customer.
 *
 * @param status the state
 * @returns a sentence in Spanish
 */
export function statusHint(status: RepairStatusCode): string {
  return STATUS_HINTS[status] ?? '';
}

const PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  repair_not_found:
    'No encontramos una reparación con ese folio y ese teléfono. Revisa los dos; si dejaste tu equipo hace unos minutos, espera un poco.',
  invalid_folio: 'El folio viene en tu comprobante, por ejemplo TLAP-RC1-00001.',
  invalid_phone: 'Escribe el teléfono que dejaste en la tienda, a 10 dígitos.',
  too_many_attempts: 'Hubo demasiados intentos con ese folio. Espera una hora y vuelve a intentar.',
  challenge_failed: 'La verificación de seguridad expiró. Vuelve a intentar.',
  rate_limited: 'Hiciste demasiadas consultas. Espera unos minutos y vuelve a intentar.',
  unavailable: 'No pudimos comunicarnos con el sistema. Intenta en un momento.',
};

/**
 * The sentence the customer reads for a refusal of the status page.
 *
 * @param code the `code` of the refusal
 * @returns a message in Spanish
 */
export function repairProblemMessage(code: string): string {
  return PROBLEM_MESSAGES[code] ?? PROBLEM_MESSAGES.unavailable!;
}
