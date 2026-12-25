import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type { AppRole } from '../identity';
import { PERMISSION_IDS } from './permission-catalog';

/** The two built-in roles a custom role may be based on (ADR 0142). The owner is never a base. */
export const BASE_ROLES = ['manager', 'cashier'] as const;

/** One of {@link BASE_ROLES}. */
export type BaseRole = (typeof BASE_ROLES)[number];

/** A built-in role as `GET /roles` shows it: read-only, it can only be copied. */
export interface RoleTemplate {
  key: AppRole;
  /** Whether a custom role may start from it; the owner may not, every permission of it is owner-only. */
  copyable: boolean;
  permissions: string[];
}

/** A custom role of the business. */
export interface CustomRole {
  id: string;
  name: string;
  baseRole: BaseRole;
  permissions: string[];
  /** How many active people have it. */
  people: number;
}

/** One permission of the catalog of the core. */
export interface CatalogPermission {
  id: string;
  ownerOnly: boolean;
}

/** What `GET /roles` answers. */
export interface RolesOverview {
  templates: RoleTemplate[];
  roles: CustomRole[];
  permissions: CatalogPermission[];
}

/** What the owner fills in for a custom role. */
export interface RoleDraft {
  name: string;
  baseRole: BaseRole;
  permissions: string[];
}

/** The role to give a person: a built-in one, or a custom role by id. */
export type RoleAssignment = { role: AppRole } | { roleId: string };

/** A client of the role endpoints bound to one request's token. Server-side only. */
export interface RolesApi {
  overview(): Promise<CoreResult<RolesOverview>>;
  create(id: string, draft: RoleDraft): Promise<CoreResult<CustomRole>>;
  update(id: string, draft: RoleDraft): Promise<CoreResult<CustomRole>>;
  remove(id: string): Promise<CoreResult<null>>;
  assign(userId: string, assignment: RoleAssignment): Promise<CoreResult<unknown>>;
}

/**
 * Creates a client of the role endpoints of the core (F4-07, ADR 0142).
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createRolesApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): RolesApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    overview() {
      return call<RolesOverview>('/roles');
    },
    create(id, draft) {
      // The UUIDv7 rendered by the page is the idempotency key: a double submit creates one role.
      return call<CustomRole>('/roles', { method: 'POST', body: JSON.stringify({ id, ...draft }) });
    },
    update(id, draft) {
      return call<CustomRole>(`/roles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(draft) });
    },
    remove(id) {
      return call<null>(`/roles/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    assign(userId, assignment) {
      return call<unknown>(`/users/${encodeURIComponent(userId)}/role`, {
        method: 'PUT',
        body: JSON.stringify(assignment),
      });
    },
  };
}

/** Upper limit of the name of a role, the same as the core. */
export const MAX_ROLE_NAME_LENGTH = 60;

/**
 * Reads and checks the role form. The core checks every field again, including that no owner-only permission is sent.
 *
 * @param data - The submitted form: `name`, `baseRole` and one `permission` per ticked box.
 * @returns The draft, or the Spanish message of the first problem.
 */
export function roleDraftFromForm(data: FormData): { draft: RoleDraft } | { problem: string } {
  const rawName = data.get('name');
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const baseRole = data.get('baseRole');
  if (name === '' || name.length > MAX_ROLE_NAME_LENGTH) {
    return { problem: `Escribe el nombre del rol (hasta ${MAX_ROLE_NAME_LENGTH} letras).` };
  }
  if (baseRole !== 'manager' && baseRole !== 'cashier') {
    return { problem: 'Elige en qué rol se basa: encargado o cajero.' };
  }
  const ticked = new Set(data.getAll('permission').filter((value): value is string => typeof value === 'string'));
  const permissions = PERMISSION_IDS.filter((id) => ticked.has(id));
  return { draft: { name, baseRole, permissions } };
}

/**
 * Reads the role picked for a person: `owner`, `manager`, `cashier`, or `custom:<id>`.
 *
 * @param value - The value of the select.
 * @returns The assignment, or `null` when the value is not one of those.
 */
export function assignmentFromValue(value: unknown): RoleAssignment | null {
  if (value === 'owner' || value === 'manager' || value === 'cashier') {
    return { role: value };
  }
  if (typeof value === 'string' && value.startsWith('custom:')) {
    const roleId = value.slice('custom:'.length);
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(roleId) ? { roleId } : null;
  }
  return null;
}

const BY_CODE: Record<string, string> = {
  owner_only_permission: 'Ese permiso es solo del dueño: no se puede dar a otro rol.',
  unknown_permission: 'Uno de los permisos ya no existe. Recarga la página.',
  invalid_name: `Escribe el nombre del rol (hasta ${MAX_ROLE_NAME_LENGTH} letras).`,
  invalid_base_role: 'Elige en qué rol se basa: encargado o cajero.',
  invalid_id: 'Recarga la página y vuelve a intentar.',
  role_name_taken: 'Ya tienes un rol con ese nombre. Elige otro.',
  role_id_reused: 'Recarga la página y vuelve a intentar.',
  role_in_use: 'Hay personas con este rol. Dales otro rol antes de borrarlo.',
  role_not_found: 'Ese rol ya no existe. Recarga la página.',
};

/**
 * Turns a failed call to the role endpoints into a Spanish message. The core's own text is never shown.
 *
 * @param result - The failed result.
 * @returns What to tell the owner.
 */
export function roleFailureMessage(result: Extract<CoreResult<unknown>, { ok: false }>): string {
  const code = result.problem.error;
  if (typeof code === 'string' && code in BY_CODE) {
    return BY_CODE[code]!;
  }
  switch (result.status) {
    case 0:
      return 'El servidor no responde. Revisa tu conexión e intenta de nuevo.';
    case 403:
      return 'Solo el dueño puede cambiar los roles.';
    case 404:
      return 'Esa persona o ese rol ya no está en tu negocio. Recarga la página.';
    case 409:
      return 'El negocio necesita al menos un dueño activo.';
    default:
      return 'No se pudo completar. Intenta de nuevo.';
  }
}
