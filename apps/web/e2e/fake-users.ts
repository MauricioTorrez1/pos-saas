/**
 * The user and role endpoints of the core (AUTH-05, F4-07) and the Pwned Passwords range API, for the Playwright tests
 * only. The real rules (business from the token, Supabase invitations, last owner, owner-only permissions) are covered
 * by UserInvitationTest and StaffRoleTest in the core.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** A password the fake range API reports as leaked. */
export const LEAKED_PASSWORD = 'Contrasena-Filtrada-1!';
/** An address the fake answers already has an account. */
export const TAKEN_EMAIL = 'ya-existe@example.com';

const OWNER_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a61';

interface FakeUser {
  id: string;
  displayName: string;
  role: string;
  customRoleId: string | null;
  active: boolean;
  hasAccount: boolean;
  self: boolean;
}

interface UsersIo {
  role: string | null;
  send(status: number, body?: unknown): void;
  sendText(status: number, body: string): void;
  readBody(): Promise<string>;
}

const initialUsers = (): FakeUser[] => [
  { id: OWNER_ID, displayName: 'Dueña de prueba', role: 'owner', customRoleId: null, active: true, hasAccount: true, self: true },
  { id: randomUUID(), displayName: 'Cajero de prueba', role: 'cashier', customRoleId: null, active: true, hasAccount: true, self: false },
];

interface FakeRole {
  id: string;
  name: string;
  baseRole: string;
  permissions: string[];
  people: number;
}

/** The owner-only permissions, as `Permission.ownerOnly()` in the core (ADR 0142). */
const OWNER_ONLY = new Set([
  'user.read',
  'user.invite',
  'user.role.change',
  'user.deactivate',
  'role.manage',
  'promotion.manage',
  'pricing.settings',
  'invoice.settings',
  'customer.erase',
]);
const CASHIER_TEMPLATE = ['product.read', 'pin.verify', 'customer.read'];

let users = initialUsers();
let roles: FakeRole[] = [];
let usersStats = { invitations: 0, lastInvitationKeys: [] as string[], pwnedPrefixes: [] as string[] };

/** Puts the people and the counters back as they started. */
export function resetUsers(): void {
  users = initialUsers();
  roles = [];
  usersStats = { invitations: 0, lastInvitationKeys: [], pwnedPrefixes: [] };
}

/** What the tests read from `GET /__stats`. */
export function usersStatsOf() {
  return usersStats;
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex').toUpperCase();
}

/**
 * Serves `GET /range/{prefix}` like api.pwnedpasswords.com, with one padding line.
 *
 * @returns `true` if it handled the request.
 */
function handleRange(url: URL, io: UsersIo): boolean {
  const match = /^\/range\/([0-9A-F]{5})$/i.exec(url.pathname);
  if (!match) {
    return false;
  }
  const prefix = match[1]!.toUpperCase();
  usersStats.pwnedPrefixes.push(prefix);
  const leaked = sha1(LEAKED_PASSWORD);
  const lines = ['0000000000000000000000000000000000A:0'];
  if (leaked.startsWith(prefix)) {
    lines.push(`${leaked.slice(5)}:42`);
  }
  io.sendText(200, lines.join('\r\n'));
  return true;
}

/**
 * Serves `GET /users`, `POST /users/invitations` and `POST /users/{id}/deactivate` for the owner.
 *
 * @returns `true` if it handled the request.
 */
export async function handleUsers(request: IncomingMessage, url: URL, io: UsersIo): Promise<boolean> {
  if (handleRange(url, io)) {
    return true;
  }
  const deactivate = /^\/users\/([0-9a-f-]{36})\/deactivate$/.exec(url.pathname);
  const assign = /^\/users\/([0-9a-f-]{36})\/role$/.exec(url.pathname);
  const roleById = /^\/roles\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (
    url.pathname !== '/users' &&
    url.pathname !== '/users/invitations' &&
    url.pathname !== '/roles' &&
    !deactivate &&
    !assign &&
    !roleById
  ) {
    return false;
  }
  if (io.role === null) {
    io.send(401);
    return true;
  }
  if (io.role !== 'owner') {
    io.send(403, { detail: 'Forbidden' });
    return true;
  }
  if (url.pathname === '/users' && request.method === 'GET') {
    io.send(200, users);
    return true;
  }
  if (url.pathname === '/users/invitations' && request.method === 'POST') {
    const key = String(request.headers['idempotency-key'] ?? '');
    const body = JSON.parse(await io.readBody()) as Record<string, unknown>;
    usersStats.lastInvitationKeys = Object.keys(body).sort();
    const earlier = users.find((user) => user.id === key);
    if (earlier) {
      io.send(200, earlier);
      return true;
    }
    if (body.email === TAKEN_EMAIL) {
      io.send(409, { detail: 'The address already has an account', error: 'account_exists' });
      return true;
    }
    usersStats.invitations += 1;
    const created: FakeUser = {
      id: key,
      displayName: String(body.displayName),
      role: String(body.role),
      customRoleId: null,
      active: true,
      hasAccount: true,
      self: false,
    };
    users = [...users, created];
    io.send(201, created);
    return true;
  }
  if (url.pathname === '/roles' || roleById) {
    await handleRoles(request, roleById?.[1] ?? null, io);
    return true;
  }
  if (assign && request.method === 'PUT') {
    const body = JSON.parse(await io.readBody()) as { role?: string; roleId?: string };
    const target = users.find((user) => user.id === assign[1] && user.active);
    const custom = body.roleId ? roles.find((role) => role.id === body.roleId) : undefined;
    if (!target || (body.roleId && !custom)) {
      io.send(404, { detail: 'Not found', error: body.roleId ? 'role_not_found' : undefined });
      return true;
    }
    const otherOwners = users.filter((user) => user.active && user.role === 'owner' && user !== target).length;
    const nextRole = custom ? custom.baseRole : String(body.role);
    if (target.role === 'owner' && nextRole !== 'owner' && otherOwners === 0) {
      io.send(409, { detail: 'A business needs at least one active owner' });
      return true;
    }
    users = users.map((user) => (user === target ? { ...user, role: nextRole, customRoleId: custom?.id ?? null } : user));
    roles = roles.map((role) => ({ ...role, people: users.filter((user) => user.customRoleId === role.id).length }));
    io.send(200, { userId: target.id, role: nextRole, customRoleId: custom?.id ?? null });
    return true;
  }
  if (deactivate && request.method === 'POST') {
    const target = users.find((user) => user.id === deactivate[1] && user.active);
    if (!target) {
      io.send(404, { detail: 'The user does not exist' });
    } else if (target.self) {
      io.send(400, { detail: 'You cannot deactivate yourself' });
    } else {
      users = users.map((user) => (user === target ? { ...user, active: false, hasAccount: false } : user));
      io.send(204);
    }
    return true;
  }
  io.send(405);
  return true;
}

/** Serves `/roles` and `/roles/{id}` like the core: templates read-only, owner-only permissions refused (F4-07). */
async function handleRoles(request: IncomingMessage, id: string | null, io: UsersIo): Promise<void> {
  if (id === null && request.method === 'GET') {
    io.send(200, {
      templates: [
        { key: 'owner', copyable: false, permissions: [] },
        { key: 'manager', copyable: true, permissions: ['product.read', 'product.write', 'report.view'] },
        { key: 'cashier', copyable: true, permissions: CASHIER_TEMPLATE },
      ],
      roles,
      permissions: [...OWNER_ONLY, ...CASHIER_TEMPLATE, 'product.write', 'report.view'].map((permission) => ({
        id: permission,
        ownerOnly: OWNER_ONLY.has(permission),
      })),
    });
    return;
  }
  if (request.method === 'DELETE' && id !== null) {
    const role = roles.find((candidate) => candidate.id === id);
    if (role && users.some((user) => user.customRoleId === id)) {
      io.send(409, { detail: 'In use', error: 'role_in_use' });
      return;
    }
    roles = roles.filter((candidate) => candidate.id !== id);
    io.send(204);
    return;
  }
  const body = JSON.parse(await io.readBody()) as { id?: string; name: string; baseRole: string; permissions: string[] };
  if (body.permissions.some((permission) => OWNER_ONLY.has(permission))) {
    io.send(422, { detail: 'Owner only', error: 'owner_only_permission' });
    return;
  }
  if (request.method === 'POST' && id === null) {
    const created: FakeRole = { id: String(body.id), name: body.name, baseRole: body.baseRole, permissions: body.permissions, people: 0 };
    roles = [...roles.filter((role) => role.id !== created.id), created];
    io.send(201, created);
    return;
  }
  if (request.method === 'PUT' && id !== null) {
    const existing = roles.find((role) => role.id === id);
    if (!existing) {
      io.send(404, { detail: 'Not found', error: 'role_not_found' });
      return;
    }
    const updated = { ...existing, name: body.name, baseRole: body.baseRole, permissions: body.permissions };
    roles = roles.map((role) => (role.id === id ? updated : role));
    io.send(200, updated);
    return;
  }
  io.send(405);
}
