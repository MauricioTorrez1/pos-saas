import type { StatementSync } from 'node:sqlite';

import type { LocalStore } from '../local-store/local-store';
import { INITIAL_CURSOR } from '../sync/pull-protocol';
import { SyncTransportError } from '../sync/sync-transport';
import type { TraceabilityBook } from '../traceability/traceability-book';
import type { BranchFeedPage } from './branch-feed-protocol';
import type { TransferBook } from './transfer-book';

/** How the register asks the core for its branch feed. */
export interface BranchFeedTransport {
  /**
   * Asks for one page of the branch feed after a cursor.
   *
   * @param cursor the cursor of the branch feed, `0` the first time
   * @param limit how many changes to ask for at most
   * @returns the page
   * @throws SyncTransportError if there was no usable answer: 404 while the core does not have the feed yet
   */
  pullBranch(cursor: string, limit: number): Promise<BranchFeedPage>;
}

/** What one run of the branch puller did. */
export interface BranchPullOutcome {
  readonly pages: number;
  readonly changes: number;
  readonly cursor: string;
  /** Why the run stopped before it caught up, or null if it did or the core does not have the feed yet. */
  readonly failure: Error | null;
}

const PAGE_SIZE = 200;

/**
 * Writes pages of the branch feed into the local database (ADR 0151): the directory of branches, the transfers that leave
 * or reach this branch, and the movements of lots and serials that the other registers of the branch made. A page and its
 * cursor are one transaction, and every write keeps what is already there, so a page applied twice changes nothing.
 */
export class BranchFeedApplier {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #transfers: Pick<TransferBook, 'saveDirectoryWithinTransaction' | 'applyFromCoreWithinTransaction'>;
  readonly #traceability: Pick<TraceabilityBook, 'applyLotMovementFromCore' | 'applySerialMovementFromCore'>;
  readonly #readCursor: StatementSync;
  readonly #writeCursor: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param transfers where the branches and the transfers are written
   * @param traceability where the lots and serials are written
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    transfers: Pick<TransferBook, 'saveDirectoryWithinTransaction' | 'applyFromCoreWithinTransaction'>,
    traceability: Pick<TraceabilityBook, 'applyLotMovementFromCore' | 'applySerialMovementFromCore'>,
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#transfers = transfers;
    this.#traceability = traceability;
    this.#readCursor = store.prepare('SELECT cursor FROM branch_pull_state WHERE tenant_id = ?');
    this.#writeCursor = store.prepare(`
      INSERT INTO branch_pull_state (tenant_id, cursor, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at
    `);
  }

  /**
   * The cursor of the branch feed.
   *
   * @returns the number of the last change applied, `0` before the first page
   */
  currentCursor(): string {
    const row = this.#readCursor.get(this.#tenantId) as unknown as { cursor: string } | undefined;
    return row?.cursor ?? INITIAL_CURSOR;
  }

  /** Starts the branch feed over, for when the core was restored from a backup. Everything written stays. */
  resetCursor(): void {
    this.#writeCursor.run(this.#tenantId, INITIAL_CURSOR, new Date().toISOString());
  }

  /**
   * Applies one page and moves the cursor with it, all or nothing.
   *
   * @param page a checked page
   * @returns the cursor after the page
   */
  apply(page: BranchFeedPage): string {
    return this.#store.transaction(() => {
      const now = new Date().toISOString();
      this.#transfers.saveDirectoryWithinTransaction(page.branch, page.branches, now);
      for (const change of page.changes) {
        if (change.entityType === 'stock_transfer') {
          this.#transfers.applyFromCoreWithinTransaction(change.payload);
        } else if (change.entityType === 'lot_movement') {
          this.#traceability.applyLotMovementFromCore(change.payload);
        } else {
          this.#traceability.applySerialMovementFromCore(change.payload);
        }
      }
      this.#writeCursor.run(this.#tenantId, page.nextCursor, now);
      return page.nextCursor;
    });
  }
}

/**
 * Downloads the branch feed page by page until caught up, apart from the catalog feed so that an old core, or a failure
 * here, never stops prices from arriving. A core that does not have the feed yet answers 404: that is not a failure, the
 * register just tries again later, so the core and the registers can be updated in any order.
 */
export class BranchFeedPuller {
  readonly #applier: BranchFeedApplier;
  readonly #transport: BranchFeedTransport;
  #running: Promise<BranchPullOutcome> | null = null;

  /**
   * @param applier where the pages are written
   * @param transport how to reach the core
   */
  constructor(applier: BranchFeedApplier, transport: BranchFeedTransport) {
    this.#applier = applier;
    this.#transport = transport;
  }

  /**
   * Pulls until caught up or until a failure; a second call while one runs joins it.
   *
   * @returns what was applied and why it stopped. It never throws.
   */
  pullAll(): Promise<BranchPullOutcome> {
    this.#running ??= this.#drain().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #drain(): Promise<BranchPullOutcome> {
    let pages = 0;
    let changes = 0;
    let failure: Error | null = null;
    try {
      let hasMore = true;
      while (hasMore) {
        const page = await this.#transport.pullBranch(this.#applier.currentCursor(), PAGE_SIZE);
        const cursor = this.#applier.apply(page);
        pages += 1;
        changes += page.changes.length;
        hasMore = page.hasMore && cursor === page.nextCursor && page.changes.length > 0;
      }
    } catch (error) {
      failure = this.#recover(error);
    }
    return { pages, changes, cursor: this.#applier.currentCursor(), failure };
  }

  #recover(error: unknown): Error | null {
    if (error instanceof SyncTransportError && error.status === 404) {
      return null;
    }
    const failure = error instanceof Error ? error : new Error(String(error));
    if (failure instanceof SyncTransportError && failure.status === 409) {
      this.#applier.resetCursor();
      return new Error('The core is behind this register, so the branch cursor was reset', { cause: failure });
    }
    return failure;
  }
}
