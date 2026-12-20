import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

import { createTemporaryUserData, forceClose, launchRegister, quitRegister, readMainPid, removeTemporaryUserData, signInWindow } from './register-harness.ts';

const REGISTER_ID = '01930000-0000-7000-8000-0000000000c1';
const TENANT_ID = '01930000-0000-7000-8000-0000000000a1';
const DEVICE_TOKEN = `${TENANT_ID}.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ`;
const GOOD_KEY = 'K7M4Q2XP';

/** What the fake core heard. */
interface CoreLog {
  readonly enrollments: { code: string; requestId: string }[];
  readonly pushes: { authorization: string | undefined; registerId: string; operations: number }[];
}

/** A fake core on this computer: it enrolls with one key, accepts every push and has no changes to give. */
async function startFakeCore(): Promise<{ url: string; log: CoreLog; server: Server }> {
  const log: CoreLog = { enrollments: [], pushes: [] };
  const readJson = async (request: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
  };
  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown): void => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    void (async () => {
      if (request.method === 'POST' && request.url === '/registers/enroll') {
        const body = await readJson(request);
        log.enrollments.push({ code: String(body.code), requestId: String(body.requestId) });
        if (body.code !== GOOD_KEY) {
          reply(400, { detail: 'The enrollment code is invalid, used or expired' });
          return;
        }
        reply(201, { registerId: REGISTER_ID, branchId: '01930000-0000-7000-8000-0000000000b1', registerCode: 'C1', deviceToken: DEVICE_TOKEN, users: [] });
        return;
      }
      if (request.method === 'POST' && request.url === '/sync/push') {
        const body = (await readJson(request)) as { registerId: string; operations: { opId: string }[] };
        log.pushes.push({ authorization: request.headers.authorization, registerId: body.registerId, operations: body.operations.length });
        reply(200, { results: body.operations.map((operation) => ({ opId: operation.opId, status: 'accepted' })) });
        return;
      }
      if (request.method === 'GET' && request.url?.startsWith('/sync/pull') === true) {
        reply(200, { changes: [], nextCursor: '0', hasMore: false });
        return;
      }
      reply(404, {});
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, log, server };
}

const test = base.extend<{
  userDataDir: string;
  core: { url: string; log: CoreLog };
  launch: () => Promise<ElectronApplication>;
}>({
  // Playwright requires an object pattern as the first argument, even when it is empty.
  userDataDir: async ({}, use) => {
    const userDataDir = createTemporaryUserData();
    await use(userDataDir);
    await removeTemporaryUserData(userDataDir);
  },
  core: async ({}, use) => {
    const { url, log, server } = await startFakeCore();
    await use({ url, log });
    await new Promise((resolve) => server.close(resolve));
  },
  // A failed test can leave the app open, and Windows would not let the folder be deleted.
  launch: async ({ userDataDir }, use) => {
    const running = new Set<number>();
    await use(async () => {
      const register = await launchRegister(userDataDir);
      const mainPid = await readMainPid(register);
      running.add(mainPid);
      register.once('close', () => running.delete(mainPid));
      return register;
    });
    await Promise.all([...running].map(forceClose));
  },
});

async function openCloudLink(page: Page): Promise<void> {
  await page.keyboard.press('F1');
  await expect(page.getByRole('heading', { name: 'Administración' })).toBeVisible();
  await expect(page.getByText('Conectar a la nube: unir esta caja')).toBeVisible();
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Conectar a la nube' })).toBeVisible();
}

test('opens «Conectar a la nube» from Administración, offline, and sells the same (E1-82)', async ({ launch }) => {
  const register = await launch();
  const page = await signInWindow(register);

  await openCloudLink(page);

  const status = page.getByLabel('Estado de la conexión');
  await expect(status).toContainText('Sin conexión');
  await expect(status).toContainText('Operaciones por subir');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('combobox', { name: 'Buscar producto' })).toBeVisible();
});

// The credential is protected with the encryption of Windows, which a Linux runner does not have. Vitest covers the rest.
test('connects with the key to a fake core, sends the outbox with the credential, survives a restart and disconnects', async ({ core, launch }) => {
  test.skip(process.platform !== 'win32', 'The credential vault needs Windows');
  // Two launches of the register plus a sync cycle take longer than the default 30 s.
  test.setTimeout(120_000);
  const register = await launch();
  const page = await signInWindow(register);
  await openCloudLink(page);

  await page.getByLabel('QR o clave').fill('ZZZZ-ZZZZ');
  await page.getByLabel('Dirección del núcleo').fill(core.url);
  await page.keyboard.press('F2');
  await expect(page.getByRole('alert')).toContainText('ya se usó o caducó');

  await page.getByLabel('QR o clave').fill(`${core.url}#k7m4-q2xp`);
  await page.getByLabel('QR o clave').press('Enter');
  await expect(page.getByText('Caja conectada.')).toBeVisible();
  await expect(page.getByLabel('Estado de la conexión')).toContainText('Conectada');
  await expect(page.getByLabel('Estado de la conexión')).toContainText('C1');
  await expect.poll(() => core.log.pushes.length, { timeout: 20_000 }).toBeGreaterThan(0);
  expect(core.log.pushes[0]).toMatchObject({ authorization: `Device ${DEVICE_TOKEN}`, registerId: REGISTER_ID });
  expect(core.log.enrollments.map((attempt) => attempt.code)).toEqual(['ZZZZZZZZ', GOOD_KEY]);
  await expect(page.getByLabel('Estado de la conexión')).toContainText('Operaciones por subir0', { timeout: 15_000 });

  await quitRegister(register);
  const pushesBefore = core.log.pushes.length;
  const reopened = await launch();
  const again = await signInWindow(reopened);
  await openCloudLink(again);
  await expect(again.getByLabel('Estado de la conexión')).toContainText('Conectada');

  await again.keyboard.press('F4');
  await expect(again.getByRole('alert')).toContainText('¿Desconectar esta caja?');
  await again.keyboard.press('F4');
  await expect(again.getByText('Caja desconectada')).toBeVisible();
  await expect(again.getByLabel('Estado de la conexión')).toContainText('Sin conexión');
  expect(core.log.pushes.length).toBeGreaterThanOrEqual(pushesBefore);
});
