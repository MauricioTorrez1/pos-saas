import type { StatementSync } from 'node:sqlite';

import {
  normalizeCoreUrl,
  parseEnrollmentInput,
  type CloudLinkSource,
  type CloudLinkStatus,
  type ConnectCloudRequest,
  type ConnectCloudResult,
} from '../../shared/cloud-link';
import type { AuditEntry } from '../audit/audit-log';
import type { LocalStore } from '../local-store/local-store';
import { uuidV7 } from '../uuid-v7';
import type { CloudCredential, CloudCredentialStore } from './cloud-credential-store';
import type { PushOutcome } from './outbox-synchronizer';
import type { SyncLoops, SyncObserver } from './start-sync';
import { SyncOutbox } from './sync-outbox';

const ENROLL_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_AFTER_SECONDS = 900;
const REGISTER_ID_SETTING = 'register_id';
/** A UUID, as the core sends the id of a register. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The device credential of ADR 0054: the business, a dot and 43 characters of base64url. */
const DEVICE_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;

/** Starts the loops that talk to a core. In the app it is `startSyncIfConfigured`; tests pass a fake. */
export type StartSync = (coreUrl: string, deviceToken: string | undefined, observer: SyncObserver) => SyncLoops | null;

/** What `CloudLink` needs. */
export interface CloudLinkOptions {
  readonly store: LocalStore;
  readonly tenantId: string;
  readonly credentials: CloudCredentialStore;
  /** `POS_SYNC_URL` and `POS_DEVICE_TOKEN`, which win over what is saved, for development and tests. */
  readonly environment: { readonly syncUrl?: string | undefined; readonly deviceToken?: string | undefined };
  readonly startSync: StartSync;
  readonly audit: { record(entry: AuditEntry): void };
  /** Replaces `fetch`. Only tests pass it. */
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

/** The fields of the answer of `POST /registers/enroll` that the register keeps. */
interface EnrollmentAnswer {
  readonly registerId: string;
  readonly registerCode: string;
  readonly deviceToken: string;
}

function parseEnrollmentAnswer(body: unknown): EnrollmentAnswer | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const { registerId, registerCode, deviceToken } = body as Record<string, unknown>;
  if (typeof registerId !== 'string' || !UUID_PATTERN.test(registerId) || typeof registerCode !== 'string' || registerCode === '') {
    return null;
  }
  return typeof deviceToken === 'string' && DEVICE_TOKEN_PATTERN.test(deviceToken) ? { registerId, registerCode, deviceToken } : null;
}

/**
 * The connection of this register with the core (E1-82, ADR 0117). It trades the key of the operator command for the
 * device credential, keeps that credential encrypted, starts and stops the loops that talk to the core, and tells the
 * screen how they are doing. Nothing here touches a sale: without a connection, or with a core that never answers, the
 * register sells and keeps its operations in the outbox exactly as before.
 */
export class CloudLink {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #credentials: CloudCredentialStore;
  readonly #environment: CloudLinkOptions['environment'];
  readonly #startSync: StartSync;
  readonly #audit: CloudLinkOptions['audit'];
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #outbox: SyncOutbox;
  readonly #saveRegisterId: StatementSync;
  readonly #resetCursor: StatementSync;
  #loops: SyncLoops | null = null;
  #source: CloudLinkSource = 'none';
  #lastSyncAt: string | null = null;
  #lastError: string | null = null;
  /** The attempt in flight, so pressing again with the same key repeats its request id and a lost answer is retried safely. */
  #attempt: { readonly key: string; readonly coreUrl: string; readonly requestId: string } | null = null;

  /** @param options the database, the credential store, the variables and the way to start the loops */
  constructor({ store, tenantId, credentials, environment, startSync, audit, fetchImpl = fetch, now = () => new Date() }: CloudLinkOptions) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#credentials = credentials;
    this.#environment = environment;
    this.#startSync = startSync;
    this.#audit = audit;
    this.#fetch = fetchImpl;
    this.#now = now;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#saveRegisterId = store.prepare(`
      INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, name) DO UPDATE SET value = excluded.value
    `);
    this.#resetCursor = store.prepare('DELETE FROM sync_pull_state WHERE tenant_id = ?');
  }

  /** Starts the loops at startup: with the variables if they are set, otherwise with what the owner saved, otherwise none. */
  start(): void {
    const syncUrl = this.#environment.syncUrl?.trim();
    if (syncUrl !== undefined && syncUrl !== '') {
      this.#source = 'environment';
      this.#run(syncUrl, this.#environment.deviceToken);
      return;
    }
    const saved = this.#credentials.read();
    if (saved !== null) {
      this.#source = 'enrolled';
      this.#run(saved.coreUrl, saved.deviceToken);
    }
  }

  /** Stops the loops, as the app quits. */
  stop(): void {
    this.#loops?.stop();
    this.#loops = null;
  }

  /** @returns whether the loops that talk to a core are running */
  isConnected(): boolean {
    return this.#loops !== null;
  }

  /**
   * Reads the code the core gave this register, which the local folios of the cards carry (E1-83, ADR 0126).
   *
   * @returns the code, such as `C1`, or null while the register was not connected from Administración
   */
  registerCode(): string | null {
    return this.#source === 'enrolled' ? (this.#credentials.read()?.registerCode ?? null) : null;
  }

  /** @returns how the connection stands, for the screen. The credential is never part of it. */
  status(): CloudLinkStatus {
    const saved = this.#source === 'enrolled' ? this.#credentials.read() : null;
    return {
      source: this.#source,
      connected: this.#loops !== null,
      canStoreCredential: this.#credentials.canStore(),
      coreUrl: this.#source === 'environment' ? (this.#environment.syncUrl?.trim() ?? null) : (saved?.coreUrl ?? null),
      registerCode: saved?.registerCode ?? null,
      connectedAt: saved?.connectedAt ?? null,
      lastSyncAt: this.#lastSyncAt,
      lastError: this.#lastError,
      pending: this.#outbox.counts().pending,
    };
  }

  /**
   * Trades the key for the device credential and starts talking to the core.
   *
   * @param request the text of the QR or the key, and the address when the QR did not bring it
   * @param actorId the owner who connects, for the audit log
   * @returns how it ended; only `connected` changes anything
   */
  async connect(request: ConnectCloudRequest, actorId: string): Promise<ConnectCloudResult> {
    if (this.#source === 'environment') {
      return { status: 'managed_by_environment' };
    }
    const input = parseEnrollmentInput(request.input);
    if (input.key === null) {
      return { status: 'invalid_input' };
    }
    const coreUrl = input.coreUrl ?? normalizeCoreUrl(request.coreUrl);
    if (coreUrl === null) {
      return { status: 'invalid_core_url' };
    }
    if (!this.#credentials.canStore()) {
      return { status: 'no_secure_storage' };
    }
    const attempt =
      this.#attempt !== null && this.#attempt.key === input.key && this.#attempt.coreUrl === coreUrl ? this.#attempt : { key: input.key, coreUrl, requestId: uuidV7() };
    this.#attempt = attempt;
    let response: Response;
    try {
      response = await this.#fetch(`${coreUrl}/registers/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ code: attempt.key, requestId: attempt.requestId }),
        signal: AbortSignal.timeout(ENROLL_TIMEOUT_MS),
      });
    } catch {
      // The attempt is kept: pressing again repeats the same request id, which the core answers safely.
      return { status: 'unreachable', message: 'No se pudo llegar al núcleo. Revisa el internet y la dirección.' };
    }
    if (response.status === 400) {
      this.#attempt = null;
      return { status: 'rejected' };
    }
    if (response.status === 429) {
      const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '', 10);
      return { status: 'too_many_attempts', retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : DEFAULT_RETRY_AFTER_SECONDS };
    }
    if (response.status !== 201) {
      return { status: 'unreachable', message: `El núcleo respondió ${response.status}. Intenta de nuevo en un momento.` };
    }
    let answer: EnrollmentAnswer | null;
    try {
      answer = parseEnrollmentAnswer(await response.json());
    } catch {
      answer = null;
    }
    if (answer === null) {
      return { status: 'unreachable', message: 'La respuesta del núcleo llegó incompleta. Intenta de nuevo con la misma clave.' };
    }
    this.#attempt = null;
    this.#adopt({ coreUrl, deviceToken: answer.deviceToken, registerId: answer.registerId, registerCode: answer.registerCode, connectedAt: this.#now().toISOString() });
    this.#audit.record({ userId: actorId, action: 'cloud.connected', entity: 'register', entityId: answer.registerId, detail: `Conectada a ${coreUrl} como ${answer.registerCode}` });
    return { status: 'connected', cloud: this.status() };
  }

  /**
   * Stops talking to the core and forgets the credential of this register. The outbox keeps every operation, so
   * connecting again later sends them. With the variables set, nothing changes.
   *
   * @param actorId the owner who disconnects, for the audit log
   * @returns how the connection stands afterwards
   */
  disconnect(actorId: string): CloudLinkStatus {
    if (this.#source !== 'enrolled') {
      return this.status();
    }
    const saved = this.#credentials.read();
    this.stop();
    this.#credentials.clear();
    this.#source = 'none';
    this.#lastSyncAt = null;
    this.#lastError = null;
    this.#audit.record({
      userId: actorId,
      action: 'cloud.disconnected',
      entity: 'register',
      entityId: saved?.registerId ?? this.#tenantId,
      detail: 'Desconectada en la caja; la credencial se borró de esta computadora',
    });
    return this.status();
  }

  /** Saves the new credential, takes the id the core gave this register, and starts over with that core. */
  #adopt(credential: CloudCredential): void {
    this.#credentials.save(credential);
    this.stop();
    this.#store.transaction(() => {
      this.#saveRegisterId.run(this.#tenantId, REGISTER_ID_SETTING, credential.registerId);
      // The cursor belongs to the core it came from; a new core starts from the beginning.
      this.#resetCursor.run(this.#tenantId);
    });
    this.#source = 'enrolled';
    this.#lastSyncAt = null;
    this.#lastError = null;
    this.#run(credential.coreUrl, credential.deviceToken);
  }

  #run(coreUrl: string, deviceToken: string | undefined): void {
    this.#loops = this.#startSync(coreUrl, deviceToken, {
      onPush: (outcome: PushOutcome) => {
        if (outcome.failure === null) {
          this.#lastSyncAt = this.#now().toISOString();
          this.#lastError = null;
        } else {
          this.#lastError = outcome.failure.message;
        }
      },
      onPull: ({ failure }) => {
        if (failure !== null) {
          this.#lastError = failure.message;
        }
      },
    });
  }
}
