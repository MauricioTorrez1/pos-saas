import { planLimitMessage } from '../onboarding/onboarding';
import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import { parseRole, type AppRole } from '../identity';

/** A person of the business as the core lists it (`GET /users`). The core keeps no e-mail. */
export interface UserAccount {
  id: string;
  displayName: string;
  /** The built-in role, or the base of the custom role. */
  role: AppRole;
  /** The custom role of the person, or `null` (F4-07, ADR 0142). */
  customRoleId: string | null;
  active: boolean;
  /** Whether the person has an account of the panel. */
  hasAccount: boolean;
  /** Whether the person is the owner looking at the list, who may not deactivate themself. */
  self: boolean;
}

/** What the owner fills in to invite someone. The business is never sent: the core takes the one of the token. */
export interface InvitationRequest {
  email: string;
  displayName: string;
  role: AppRole;
}

/** A client of the user endpoints bound to one request's token. Server-side only. */
export interface UsersApi {
  list(): Promise<CoreResult<UserAccount[]>>;
  invite(idempotencyKey: string, request: InvitationRequest): Promise<CoreResult<UserAccount>>;
  deactivate(id: string): Promise<CoreResult<null>>;
}

/**
 * Creates a client of the user endpoints of the core (AUTH-05, ADR 0122).
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createUsersApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): UsersApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    list() {
      return call<UserAccount[]>('/users');
    },
    invite(idempotencyKey, request) {
      return call<UserAccount>('/users/invitations', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(request),
      });
    },
    deactivate(id) {
      return call<null>(`/users/${encodeURIComponent(id)}/deactivate`, { method: 'POST' });
    },
  };
}

/** Upper limit of a display name, the same as the core. */
export const MAX_DISPLAY_NAME_LENGTH = 80;

const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/**
 * Reads and checks the invitation form. The core checks every field again.
 *
 * @param data - The submitted form.
 * @returns The request, or the Spanish message of the first problem.
 */
export function invitationFromForm(data: FormData): { request: InvitationRequest } | { problem: string } {
  const value = (name: string) => {
    const raw = data.get(name);
    return typeof raw === 'string' ? raw.trim() : '';
  };
  const email = value('email').toLowerCase();
  const displayName = value('displayName');
  const role = parseRole(value('role'));
  if (!EMAIL_PATTERN.test(email)) {
    return { problem: 'Escribe un correo válido, por ejemplo ana@ejemplo.com.' };
  }
  if (displayName === '' || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    return { problem: `Escribe el nombre de la persona (hasta ${MAX_DISPLAY_NAME_LENGTH} letras).` };
  }
  if (role === null) {
    return { problem: 'Elige el rol de la persona.' };
  }
  return { request: { email, displayName, role } };
}

/**
 * Turns a failed call to the user endpoints into a Spanish message. The core's own text is never shown.
 *
 * @param result - The failed result.
 * @returns What to tell the owner.
 */
export function userFailureMessage(result: Extract<CoreResult<unknown>, { ok: false }>): string {
  const code = result.problem.error;
  if (code === 'account_exists') {
    return 'Ese correo ya tiene una cuenta. Si es de una persona dada de baja, pide ayuda para reactivarla.';
  }
  if (code === 'invitations_not_configured') {
    return 'Este servidor todavía no puede mandar invitaciones. Falta la llave del proveedor de cuentas.';
  }
  if (code === 'identity_provider_unavailable') {
    return 'El proveedor de cuentas no respondió. Intenta de nuevo en unos minutos.';
  }
  const overPlan = planLimitMessage(result.status, result.problem);
  if (overPlan !== null) {
    return overPlan;
  }
  switch (result.status) {
    case 0:
      return 'El servidor no responde. Revisa tu conexión e intenta de nuevo.';
    case 400:
      return 'Revisa los datos: alguno no es válido.';
    case 403:
      return 'Solo el dueño puede invitar o dar de baja a personas.';
    case 404:
      return 'Esa persona ya no está activa en tu negocio.';
    case 409:
      return 'El negocio necesita al menos un dueño activo.';
    default:
      return 'No se pudo completar. Intenta de nuevo.';
  }
}
