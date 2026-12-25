import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { canAccess } from '../access';
import type { PanelConfig } from '../config';
import { PERMISSION_IDS } from './permission-catalog';
import { assignmentFromValue, createRolesApi, roleDraftFromForm, roleFailureMessage } from './roles-api';

const CONFIG = { coreApiUrl: 'http://core.test' } as unknown as PanelConfig;
const ROLE_ID = '0193a5c0-0000-7000-8000-00000000c001';
const USER_ID = '0193a5c0-0000-7000-8000-000000003001';
const REPO = resolve(__dirname, '../../../../..');

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      data.append(name, item);
    }
  }
  return data;
}

function fakeCore(body: unknown = {}, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('permission catalog', () => {
  it('lists every permission of the core exactly once', () => {
    const java = readFileSync(resolve(REPO, 'services/core/src/main/java/io/github/mauriciotorrez1/pos/security/Permission.java'), 'utf8');
    const coreIds = [...java.matchAll(/^\s+[A-Z_]+\("([a-z.]+)"/gm)].map((match) => match[1]);

    expect(new Set(PERMISSION_IDS).size).toBe(PERMISSION_IDS.length);
    expect([...PERMISSION_IDS].sort()).toEqual([...coreIds].sort());
  });

  it('matches the plain-Spanish table the family reviews', () => {
    const document = readFileSync(resolve(REPO, 'docs/permisos.md'), 'utf8');
    const section = document.slice(document.indexOf('## Qué significa cada permiso'));
    const documented = [...section.matchAll(/^\| `([a-z.]+)` \|/gm)].map((match) => match[1]);

    expect([...documented].sort()).toEqual([...PERMISSION_IDS].sort());
  });
});

describe('createRolesApi', () => {
  it('creates with the id of the page in the body', async () => {
    const fetcher = fakeCore({ id: ROLE_ID }, 201);
    await createRolesApi(CONFIG, 'token', fetcher as unknown as typeof fetch).create(ROLE_ID, {
      name: 'Cajero de fin de semana',
      baseRole: 'cashier',
      permissions: ['product.read'],
    });

    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe('/roles');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      id: ROLE_ID,
      name: 'Cajero de fin de semana',
      baseRole: 'cashier',
      permissions: ['product.read'],
    });
  });

  it('gives a custom role by id and a built-in one by name', async () => {
    const fetcher = fakeCore({});
    const api = createRolesApi(CONFIG, 'token', fetcher as unknown as typeof fetch);
    await api.assign(USER_ID, { roleId: ROLE_ID });
    await api.assign(USER_ID, { role: 'manager' });

    const calls = fetcher.mock.calls as unknown as [URL, RequestInit][];
    expect(calls[0]![0].pathname).toBe(`/users/${USER_ID}/role`);
    expect(calls[0]![1].method).toBe('PUT');
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({ roleId: ROLE_ID });
    expect(JSON.parse(calls[1]![1].body as string)).toEqual({ role: 'manager' });
  });
});

describe('roleDraftFromForm', () => {
  it('keeps the ticked permissions in the order of the catalog and drops unknown ones', () => {
    const parsed = roleDraftFromForm(
      form({ name: '  Repartidor ', baseRole: 'cashier', permission: ['receivables.read', 'product.read', 'made.up'] }),
    );

    expect(parsed).toEqual({
      draft: { name: 'Repartidor', baseRole: 'cashier', permissions: ['product.read', 'receivables.read'] },
    });
  });

  it('refuses an empty name and an owner base', () => {
    expect(roleDraftFromForm(form({ name: ' ', baseRole: 'cashier' }))).toHaveProperty('problem');
    expect(roleDraftFromForm(form({ name: 'Otro dueño', baseRole: 'owner' }))).toHaveProperty('problem');
  });
});

describe('assignmentFromValue', () => {
  it('reads built-in roles and custom ones', () => {
    expect(assignmentFromValue('cashier')).toEqual({ role: 'cashier' });
    expect(assignmentFromValue(`custom:${ROLE_ID}`)).toEqual({ roleId: ROLE_ID });
    expect(assignmentFromValue('custom:nope')).toBeNull();
    expect(assignmentFromValue('admin')).toBeNull();
  });
});

describe('roleFailureMessage', () => {
  it('explains the guardrails of the core in Spanish', () => {
    const failure = (status: number, error?: string) => ({ ok: false as const, status, detail: null, problem: { error } });

    expect(roleFailureMessage(failure(422, 'owner_only_permission'))).toContain('solo del dueño');
    expect(roleFailureMessage(failure(409, 'role_in_use'))).toContain('Dales otro rol');
    expect(roleFailureMessage(failure(409, 'role_name_taken'))).toContain('ese nombre');
    expect(roleFailureMessage(failure(409))).toContain('al menos un dueño');
  });
});

describe('access', () => {
  it('lets only the owner open the roles screen', () => {
    expect(canAccess('/users/roles', 'owner')).toBe(true);
    expect(canAccess('/users/roles/new', 'manager')).toBe(false);
    expect(canAccess('/users/roles', 'cashier')).toBe(false);
  });
});
