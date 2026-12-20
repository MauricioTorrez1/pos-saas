import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Encrypts with a key only this Windows user has. In the app it is Electron's `safeStorage` (DPAPI on Windows). */
export interface SecretBox {
  /** Whether the system can encrypt here. Without it nothing is written: the credential never lands in plain text. */
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** What the register keeps after it joined the core (E1-82, ADR 0117). */
export interface CloudCredential {
  /** The address of the core, such as `https://pos-core-123.us-east1.run.app`. */
  readonly coreUrl: string;
  /** The device credential `<tenantId>.<secret>` of ADR 0054. Secret. */
  readonly deviceToken: string;
  /** The id of this register in the core. */
  readonly registerId: string;
  /** The code of this register in the core, such as `C1`. */
  readonly registerCode: string;
  /** When it was connected, in ISO 8601. */
  readonly connectedAt: string;
}

/** The register cannot protect the credential on this computer, so it refuses to keep it. */
export class SecureStorageUnavailableError extends Error {
  constructor() {
    super('Windows cannot protect the credential on this computer');
    this.name = 'SecureStorageUnavailableError';
  }
}

const FILE_NAME = 'cloud-link.bin';

function isCredential(value: unknown): value is CloudCredential {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const fields = value as Record<string, unknown>;
  return ['coreUrl', 'deviceToken', 'registerId', 'registerCode', 'connectedAt'].every((name) => typeof fields[name] === 'string' && fields[name] !== '');
}

/**
 * Keeps the credential of the connection in one file, encrypted as a whole, beside the database and never inside it, so a
 * copy of `pos.db` or of a backup does not carry it. A file that cannot be decrypted or read counts as no connection: the
 * register then sells as before and the owner connects again.
 */
export class CloudCredentialStore {
  readonly #file: string;
  readonly #box: SecretBox;

  /**
   * @param directory the user data folder of the app
   * @param box what encrypts the file
   */
  constructor(directory: string, box: SecretBox) {
    this.#file = join(directory, FILE_NAME);
    this.#box = box;
  }

  /** @returns whether the system can encrypt the credential here */
  canStore(): boolean {
    return this.#box.isEncryptionAvailable();
  }

  /** @returns the saved credential, or null if there is none or it cannot be read */
  read(): CloudCredential | null {
    if (!existsSync(this.#file) || !this.#box.isEncryptionAvailable()) {
      return null;
    }
    try {
      const value: unknown = JSON.parse(this.#box.decryptString(readFileSync(this.#file)));
      return isCredential(value) ? value : null;
    } catch {
      // Another Windows user, another computer, or a damaged file: the connection is simply lost.
      return null;
    }
  }

  /**
   * Saves the credential, replacing the one before. The file is written beside and then renamed, so a crash never leaves
   * half a file.
   *
   * @param credential what to keep
   * @throws SecureStorageUnavailableError if the system cannot encrypt here
   */
  save(credential: CloudCredential): void {
    if (!this.#box.isEncryptionAvailable()) {
      throw new SecureStorageUnavailableError();
    }
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, this.#box.encryptString(JSON.stringify(credential)));
    renameSync(temporary, this.#file);
  }

  /** Forgets the credential. Forgetting twice is fine. */
  clear(): void {
    rmSync(this.#file, { force: true });
  }
}
