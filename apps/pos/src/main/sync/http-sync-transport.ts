import { parsePushResponse, type SyncPushRequest, type SyncPushResponse } from './sync-protocol';
import { parsePullResponse, type PullPage } from './pull-protocol';
import { parseBranchFeedResponse, type BranchFeedPage } from '../branches/branch-feed-protocol';
import type { BranchFeedTransport } from '../branches/branch-feed-puller';
import { parseBusinessSetupResponse } from '../dining/business-setup-protocol';
import type { BusinessSetupTransport } from '../dining/business-setup-puller';
import type { BusinessSetup } from '../../shared/dining';
import { SyncTransportError, type PullTransport, type SyncTransport } from './sync-transport';

const DEFAULT_TIMEOUT_MS = 15_000;

/** What `HttpSyncTransport` needs. */
export interface HttpSyncTransportOptions {
  /** Address of the core, such as `https://core.example.com`. The paths `/sync/push` and `/sync/pull` are added. */
  readonly baseUrl: string;
  /** Longest a push may take before it counts as a failure, so a dead connection never hangs the loop. */
  readonly timeoutMs?: number;
  /**
   * The device credential the core gave this register when it enrolled (`<tenantId>.<secret>`, ADR 0054). It goes in
   * `Authorization: Device <credential>` and nowhere else: it is never logged and never part of an error message.
   * Without it the core answers 401 and the operations wait in the outbox.
   */
  readonly deviceToken?: string;
  /** Replaces `fetch`. Only tests pass it. */
  readonly fetchImpl?: typeof fetch;
}

/** Sends batches to `POST /sync/push` and reads `GET /sync/pull` over HTTP. The register signs in with its device credential (E1-41). */
export class HttpSyncTransport implements SyncTransport, PullTransport, BranchFeedTransport, BusinessSetupTransport {
  readonly #url: string;
  readonly #pullUrl: string;
  readonly #branchPullUrl: string;
  readonly #setupUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #auth: Record<string, string>;

  /** @param options where the core is and the credential of this register */
  constructor({ baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, deviceToken, fetchImpl = fetch }: HttpSyncTransportOptions) {
    const root = baseUrl.replace(/\/+$/, '');
    this.#url = `${root}/sync/push`;
    this.#pullUrl = `${root}/sync/pull`;
    this.#branchPullUrl = `${root}/sync/branch-pull`;
    this.#setupUrl = `${root}/sync/business-setup`;
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
    const token = deviceToken?.trim();
    this.#auth = token === undefined || token === '' ? {} : { Authorization: `Device ${token}` };
  }

  /** {@inheritDoc SyncTransport.push} */
  async push(request: SyncPushRequest): Promise<SyncPushResponse> {
    let response: Response;
    try {
      response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...this.#auth },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new SyncTransportError('The core could not be reached', null, cause);
    }
    if (!response.ok) {
      // The body is not read: an error page says nothing the register can act on, and it could be large.
      throw new SyncTransportError(`The core answered ${response.status}`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      // A cut in the middle of the answer: the core may have stored the batch, and sending it again is safe.
      throw new SyncTransportError('The answer of the core was cut off', response.status, cause);
    }
    return parsePushResponse(body);
  }

  /** {@inheritDoc PullTransport.pull} */
  async pull(cursor: string, limit: number): Promise<PullPage> {
    return parsePullResponse(await this.#getPage(this.#pullUrl, cursor, limit));
  }

  /** {@inheritDoc BranchFeedTransport.pullBranch} */
  async pullBranch(cursor: string, limit: number): Promise<BranchFeedPage> {
    return parseBranchFeedResponse(await this.#getPage(this.#branchPullUrl, cursor, limit));
  }

  /** {@inheritDoc BusinessSetupTransport.businessSetup} */
  async businessSetup(): Promise<BusinessSetup> {
    return parseBusinessSetupResponse(await this.#getJson(this.#setupUrl));
  }

  async #getPage(url: string, cursor: string, limit: number): Promise<unknown> {
    return this.#getJson(`${url}?${new URLSearchParams({ cursor, limit: String(limit) })}`);
  }

  async #getJson(url: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...this.#auth },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new SyncTransportError('The core could not be reached', null, cause);
    }
    if (!response.ok) {
      throw new SyncTransportError(`The core answered ${response.status}`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      // Nothing was applied, so asking again with the same cursor is safe.
      throw new SyncTransportError('The answer of the core was cut off', response.status, cause);
    }
    return body;
  }
}
