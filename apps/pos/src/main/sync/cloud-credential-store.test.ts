import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CloudCredentialStore, SecureStorageUnavailableError, type CloudCredential, type SecretBox } from './cloud-credential-store';

/** Stands in for `safeStorage`: it reverses and shifts the bytes, so the file never holds the text as it was. */
function fakeBox(available = true): SecretBox {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText) => Buffer.from([...Buffer.from(plainText, 'utf8')].reverse().map((byte) => (byte + 7) % 256)),
    decryptString: (encrypted) => Buffer.from([...encrypted].map((byte) => (byte + 249) % 256).reverse()).toString('utf8'),
  };
}

const CREDENTIAL: CloudCredential = {
  coreUrl: 'https://core.example.com',
  deviceToken: '01930000-0000-7000-8000-000000000001.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
  registerId: '01930000-0000-7000-8000-0000000000c1',
  registerCode: 'C1',
  connectedAt: '2026-12-19T18:00:00.000Z',
};

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cloud-credential-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('the credential of the connection', () => {
  it('is saved encrypted and read back whole', () => {
    const store = new CloudCredentialStore(directory, fakeBox());

    store.save(CREDENTIAL);

    const onDisk = readFileSync(join(directory, 'cloud-link.bin'));
    expect(onDisk.toString('utf8')).not.toContain(CREDENTIAL.deviceToken);
    expect(onDisk.toString('utf8')).not.toContain('deviceToken');
    expect(store.read()).toEqual(CREDENTIAL);
  });

  it('is never written when the system cannot encrypt it', () => {
    const store = new CloudCredentialStore(directory, fakeBox(false));

    expect(store.canStore()).toBe(false);
    expect(() => store.save(CREDENTIAL)).toThrow(SecureStorageUnavailableError);
    expect(store.read()).toBeNull();
  });

  it('counts as no connection when the file is damaged or from another user', () => {
    writeFileSync(join(directory, 'cloud-link.bin'), Buffer.from('not encrypted by this user'));
    const store = new CloudCredentialStore(directory, {
      ...fakeBox(),
      decryptString: () => {
        throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      },
    });

    expect(store.read()).toBeNull();
  });

  it('counts as no connection when a field is missing', () => {
    const store = new CloudCredentialStore(directory, fakeBox());
    store.save({ ...CREDENTIAL, deviceToken: '' });

    expect(store.read()).toBeNull();
  });

  it('is forgotten, and forgetting twice is fine', () => {
    const store = new CloudCredentialStore(directory, fakeBox());
    store.save(CREDENTIAL);

    store.clear();
    store.clear();

    expect(store.read()).toBeNull();
  });
});
