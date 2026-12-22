import { describe, expect, it, vi } from 'vitest';
import { canAccess } from '../access';
import type { PanelConfig } from '../config';
import { createUsersApi, invitationFromForm, userFailureMessage } from './users-api';

const CONFIG = { coreApiUrl: 'http://core.test' } as unknown as PanelConfig;
const USER_ID = '0193a5c0-0000-7000-8000-000000003001';
const KEY = '0193a5c0-0000-7000-8000-00000000b001';

function fakeCore(body: unknown = {}, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

describe('createUsersApi', () => {
  it('invites with the key and no business in the body', async () => {
    const fetcher = fakeCore({ id: KEY }, 201);
    await createUsersApi(CONFIG, 'token', fetcher as unknown as typeof fetch).invite(KEY, {
      email: 'ana@example.com',
      displayName: 'Ana',
      role: 'cashier',
    });

    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe('/users/invitations');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse(init.body as string)).toEqual({ email: 'ana@example.com', displayName: 'Ana', role: 'cashier' });
  });

  it('deactivates by id', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    await createUsersApi(CONFIG, 'token', fetcher as unknown as typeof fetch).deactivate(USER_ID);

    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe(`/users/${USER_ID}/deactivate`);
    expect(init.method).toBe('POST');
  });
});

describe('invitationFromForm', () => {
  it('trims the fields and lowers the address', () => {
    expect(invitationFromForm(form({ email: ' Ana@Example.COM ', displayName: ' Ana López ', role: 'manager' }))).toEqual({
      request: { email: 'ana@example.com', displayName: 'Ana López', role: 'manager' },
    });
  });

  it('refuses a bad address, an empty name or an unknown role', () => {
    expect(invitationFromForm(form({ email: 'ana', displayName: 'Ana', role: 'cashier' }))).toHaveProperty('problem');
    expect(invitationFromForm(form({ email: 'ana@example.com', displayName: ' ', role: 'cashier' }))).toHaveProperty('problem');
    expect(invitationFromForm(form({ email: 'ana@example.com', displayName: 'Ana', role: 'admin' }))).toHaveProperty('problem');
  });
});

describe('userFailureMessage', () => {
  it('explains the codes of the core in Spanish without echoing its text', () => {
    const failure = (status: number, problem: Record<string, unknown>) =>
      ({ ok: false, status, detail: 'internal text', problem }) as const;

    expect(userFailureMessage(failure(409, { error: 'account_exists' }))).toContain('ya tiene una cuenta');
    expect(userFailureMessage(failure(503, { error: 'invitations_not_configured' }))).toContain('todavía no puede');
    expect(userFailureMessage(failure(404, {}))).toContain('ya no está activa');
    expect(userFailureMessage(failure(500, {}))).not.toContain('internal text');
  });
});

describe('access to /users', () => {
  it('is only for the owner', () => {
    expect(canAccess('/users', 'owner')).toBe(true);
    expect(canAccess('/users', 'manager')).toBe(false);
    expect(canAccess('/users', 'cashier')).toBe(false);
  });
});
