/**
 * The user endpoints of the core (AUTH-05) and the Pwned Passwords range API, for the Playwright tests only. The real
 * rules (business from the token, Supabase invitations, last owner) are covered by UserInvitationTest in the core.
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
  { id: OWNER_ID, displayName: 'Dueña de prueba', role: 'owner', active: true, hasAccount: true, self: true },
  { id: randomUUID(), displayName: 'Cajero de prueba', role: 'cashier', active: true, hasAccount: true, self: false },
];

let users = initialUsers();
let usersStats = { invitations: 0, lastInvitationKeys: [] as string[], pwnedPrefixes: [] as string[] };

/** Puts the people and the counters back as they started. */
export function resetUsers(): void {
  users = initialUsers();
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
  if (url.pathname !== '/users' && url.pathname !== '/users/invitations' && !deactivate) {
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
      active: true,
      hasAccount: true,
      self: false,
    };
    users = [...users, created];
    io.send(201, created);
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
