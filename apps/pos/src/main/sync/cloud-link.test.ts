import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEntry } from '../audit/audit-log';
import { LocalStore } from '../local-store/local-store';
import { CloudCredentialStore, type SecretBox } from './cloud-credential-store';
import { CloudLink, type StartSync } from './cloud-link';
import type { SyncObserver } from './start-sync';
import { registerIdOf } from './register-identity';
import { SyncOutbox } from './sync-outbox';

const TENANT = 'tenant-a';
const OWNER = 'owner-1';
const CORE = 'https://core.example.com';
const REGISTER_ID = '01930000-0000-7000-8000-0000000000c1';
const TOKEN = '01930000-0000-7000-8000-000000000001.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

const box: SecretBox = {
  isEncryptionAvailable: () => true,
  encryptString: (plainText) => Buffer.from(plainText, 'utf8').reverse(),
  decryptString: (encrypted) => Buffer.from(encrypted).reverse().toString('utf8'),
};

let directory: string;
let store: LocalStore;
let audit: AuditEntry[];
let started: { coreUrl: string; deviceToken: string | undefined; observer: SyncObserver; stop: ReturnType<typeof vi.fn> }[];

const startSync: StartSync = (coreUrl, deviceToken, observer) => {
  const stop = vi.fn();
  started.push({ coreUrl, deviceToken, observer, stop });
  return { stop, nudge: vi.fn() };
};

function answer(status: number, body: unknown = {}, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function enrolled(): Response {
  return answer(201, { registerId: REGISTER_ID, branchId: '01930000-0000-7000-8000-0000000000b1', registerCode: 'C1', deviceToken: TOKEN, users: [] });
}

function linkWith(fetchImpl: typeof fetch, environment: { syncUrl?: string; deviceToken?: string } = {}, canEncrypt = true): CloudLink {
  return new CloudLink({
    store,
    tenantId: TENANT,
    credentials: new CloudCredentialStore(directory, { ...box, isEncryptionAvailable: () => canEncrypt }),
    environment,
    startSync,
    audit: { record: (entry) => audit.push(entry) },
    fetchImpl,
    now: () => new Date('2026-12-19T18:00:00.000Z'),
  });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cloud-link-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  audit = [];
  started = [];
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('connecting the register to the core', () => {
  it('trades the key of the QR for the credential, keeps it, takes the register id and starts the loops', async () => {
    registerIdOf(store, TENANT);
    store.prepare("INSERT INTO sync_pull_state (tenant_id, cursor, updated_at) VALUES (?, '1234', '2026-01-01T00:00:00Z')").run(TENANT);
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(enrolled()));
    const link = linkWith(fetchImpl);
    link.start();

    const result = await link.connect({ input: `${CORE}#k7m4-q2xp`, coreUrl: '' }, OWNER);

    expect(result.status).toBe('connected');
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`${CORE}/registers/enroll`);
    const body = JSON.parse(String(init?.body)) as { code: string; requestId: string };
    expect(body.code).toBe('K7M4Q2XP');
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ coreUrl: CORE, deviceToken: TOKEN });
    expect(registerIdOf(store, TENANT)).toBe(REGISTER_ID);
    expect(store.prepare('SELECT count(*) AS total FROM sync_pull_state WHERE tenant_id = ?').get(TENANT)).toEqual({ total: 0 });
    expect(link.status()).toMatchObject({ source: 'enrolled', connected: true, coreUrl: CORE, registerCode: 'C1', connectedAt: '2026-12-19T18:00:00.000Z' });
    expect(JSON.stringify(link.status())).not.toContain(TOKEN);
    expect(audit).toEqual([expect.objectContaining({ userId: OWNER, action: 'cloud.connected', entityId: REGISTER_ID })]);
    expect(audit[0]?.detail).not.toContain(TOKEN);
  });

  it('starts again with the saved credential when the register opens, without any variable', async () => {
    await linkWith(() => Promise.resolve(enrolled())).connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER);
    started = [];

    const reopened = linkWith(() => Promise.reject(new Error('no network')));
    reopened.start();

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ coreUrl: CORE, deviceToken: TOKEN });
    expect(reopened.isConnected()).toBe(true);
  });

  it('lets the variables win over what was saved, and then does not change the connection', async () => {
    await linkWith(() => Promise.resolve(enrolled())).connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER);
    started = [];
    const fetchImpl = vi.fn<typeof fetch>();

    const link = linkWith(fetchImpl, { syncUrl: 'http://127.0.0.1:9000', deviceToken: 'dev-token' });
    link.start();

    expect(started[0]).toMatchObject({ coreUrl: 'http://127.0.0.1:9000', deviceToken: 'dev-token' });
    expect(link.status()).toMatchObject({ source: 'environment', coreUrl: 'http://127.0.0.1:9000' });
    expect(await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).toEqual({ status: 'managed_by_environment' });
    expect(link.disconnect(OWNER).source).toBe('environment');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [{ input: 'not a key', coreUrl: CORE }, 'invalid_input'],
    [{ input: 'K7M4-Q2XP', coreUrl: '' }, 'invalid_core_url'],
    [{ input: 'K7M4-Q2XP', coreUrl: 'http://core.example.com' }, 'invalid_core_url'],
  ])('refuses %j before calling the core', async (request, status) => {
    const fetchImpl = vi.fn<typeof fetch>();

    expect((await linkWith(fetchImpl).connect(request, OWNER)).status).toBe(status);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses to connect when Windows cannot protect the credential', async () => {
    const fetchImpl = vi.fn<typeof fetch>();

    expect(await linkWith(fetchImpl, {}, false).connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).toEqual({ status: 'no_secure_storage' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('says the key was rejected, and asks to wait when the core counted too many wrong keys', async () => {
    const answers = [answer(400), answer(429, {}, { 'Retry-After': '600' }), answer(503)];
    const link = linkWith(() => Promise.resolve(answers.shift()!));

    expect(await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).toEqual({ status: 'rejected' });
    expect(await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).toEqual({ status: 'too_many_attempts', retryAfterSeconds: 600 });
    expect((await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).status).toBe('unreachable');
    expect(link.isConnected()).toBe(false);
    expect(started).toHaveLength(0);
  });

  it('repeats the same request id when the answer was lost, so the core can answer again safely', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(enrolled());
    const link = linkWith(fetchImpl);

    expect((await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).status).toBe('unreachable');
    expect((await link.connect({ input: 'k7m4q2xp', coreUrl: `${CORE}/` }, OWNER)).status).toBe('connected');

    const ids = fetchImpl.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { requestId: string }).requestId);
    expect(ids[0]).toBe(ids[1]);
  });

  it('does not trust an answer without a valid credential', async () => {
    const link = linkWith(() => Promise.resolve(answer(201, { registerId: REGISTER_ID, registerCode: 'C1', deviceToken: 'short' })));

    expect((await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER)).status).toBe('unreachable');
    expect(link.isConnected()).toBe(false);
  });

  it('shows the last good push, the last problem and what waits in the outbox', async () => {
    const link = linkWith(() => Promise.resolve(enrolled()));
    await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER);
    store.transaction(() => new SyncOutbox(store, TENANT).enqueue('stock.adjusted', { productId: 'p1' }));
    const { observer } = started[0]!;

    observer.onPush?.({ accepted: 3, duplicates: 0, quarantined: 0, remaining: 1, failure: new Error('The core answered 503') });
    expect(link.status()).toMatchObject({ lastSyncAt: null, lastError: 'The core answered 503', pending: 1 });
    observer.onPush?.({ accepted: 1, duplicates: 0, quarantined: 0, remaining: 0, failure: null });
    expect(link.status()).toMatchObject({ lastSyncAt: '2026-12-19T18:00:00.000Z', lastError: null });
  });
});

describe('disconnecting', () => {
  it('stops the loops, forgets the credential and keeps the outbox', async () => {
    const link = linkWith(() => Promise.resolve(enrolled()));
    await link.connect({ input: 'K7M4-Q2XP', coreUrl: CORE }, OWNER);
    store.transaction(() => new SyncOutbox(store, TENANT).enqueue('stock.adjusted', { productId: 'p1' }));

    const status = link.disconnect(OWNER);

    expect(started[0]?.stop).toHaveBeenCalledOnce();
    expect(status).toMatchObject({ source: 'none', connected: false, coreUrl: null, pending: 1 });
    expect(new CloudCredentialStore(directory, box).read()).toBeNull();
    expect(audit.map((entry) => entry.action)).toEqual(['cloud.connected', 'cloud.disconnected']);
    started = [];
    linkWith(vi.fn<typeof fetch>()).start();
    expect(started).toHaveLength(0);
  });
});
