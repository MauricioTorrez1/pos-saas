import { BranchFeedApplier, BranchFeedPuller } from '../branches/branch-feed-puller';
import type { TransferBook } from '../branches/transfer-book';
import type { CustomerBook } from '../customers/customer-book';
import { BusinessSetupPuller } from '../dining/business-setup-puller';
import type { BusinessSetup } from '../../shared/dining';
import type { LocalStore } from '../local-store/local-store';
import type { TraceabilityBook } from '../traceability/traceability-book';
import { ChangeApplier } from './change-applier';
import { ChangePuller } from './change-puller';
import { HttpSyncTransport } from './http-sync-transport';
import { OutboxSynchronizer, type PushOutcome } from './outbox-synchronizer';
import { registerIdOf } from './register-identity';
import { SyncOutbox } from './sync-outbox';
import { DEFAULT_PULL_INTERVAL_MS, SyncScheduler } from './sync-scheduler';

/** Hears how each run of the loops ended, so the screen can show when the register last talked to the core. */
export interface SyncObserver {
  /** After each push: what was sent, what is left, and why it stopped if it failed. */
  readonly onPush?: (outcome: PushOutcome) => void;
  /** After each pull: why it stopped if it failed. */
  readonly onPull?: (outcome: { readonly failure: Error | null }) => void;
}

/** Where the branch feed is written (ADR 0151): the branches and transfers, and the lots and serials. */
export interface BranchFeedTargets {
  readonly transfers: Pick<TransferBook, 'saveDirectoryWithinTransaction' | 'applyFromCoreWithinTransaction'>;
  readonly traceability: Pick<TraceabilityBook, 'applyLotMovementFromCore' | 'applySerialMovementFromCore'>;
  /** Where the setup of the modules is written (F4-19, ADR 0157); without it the register does not read it. */
  readonly businessSetup?: (setup: BusinessSetup) => void;
}

/** The two loops that keep the register and the core in step, stopped together. */
export interface SyncLoops {
  /** Stops both loops. A request already on the wire finishes, but no other starts. */
  stop(): void;
  /** Pushes and pulls now and forgets the failures, for when the connection comes back. */
  nudge(): void;
}

/**
 * Starts the loops that talk to the core, if the register was told where the core is: one sends the outbox, and the other
 * downloads the catalog, prices and permissions that changed (RF-023). Each runs apart from the other and from the sales,
 * so a core that answers slowly, or never, stops neither the other loop nor a sale. Without an address the register sells exactly the same and just keeps the operations in its outbox, because the core does not exist for every
 * install yet. Nothing here can stop a sale: a failure is logged and tried again later.
 *
 * @param store the open local database
 * @param tenantId the business of this register
 * @param coreUrl the address of the core, such as `https://core.example.com`, or undefined to stay offline
 * @param deviceToken the device credential received when the register enrolled, or undefined if it is not enrolled yet
 * @param customers where the customers that come from the core are written (F2-04)
 * @param observer hears the end of each run, for the connection status (E1-82)
 * @param branchFeed where the branch feed is written; without it the register does not follow its branch (ADR 0151)
 * @returns the running loops, or null when no address was given
 */
export function startSyncIfConfigured(
  store: LocalStore,
  tenantId: string,
  coreUrl: string | undefined,
  deviceToken?: string,
  customers: Pick<CustomerBook, 'applyFromCore'> | null = null,
  observer: SyncObserver = {},
  branchFeed: BranchFeedTargets | null = null,
): SyncLoops | null {
  if (coreUrl === undefined || coreUrl.trim() === '') {
    return null;
  }
  const transport = new HttpSyncTransport({ baseUrl: coreUrl.trim(), ...(deviceToken === undefined ? {} : { deviceToken }) });
  const pusher = new SyncScheduler({
    synchronizer: new OutboxSynchronizer({
      outbox: new SyncOutbox(store, tenantId),
      transport,
      registerId: registerIdOf(store, tenantId),
    }),
    onRun: (outcome) => {
      if (outcome.failure !== null) {
        console.warn(`Sync is waiting: ${outcome.failure.message} (${outcome.remaining} operations pending)`);
      }
      observer.onPush?.(outcome);
    },
  });
  const puller = new ChangePuller({ applier: new ChangeApplier(store, tenantId, customers), transport });
  // The branch feed runs after the catalog in the same loop, and its own failure never hides the catalog's (ADR 0151).
  const branchPuller = branchFeed === null ? null : new BranchFeedPuller(new BranchFeedApplier(store, tenantId, branchFeed.transfers, branchFeed.traceability), transport);
  const setupPuller = branchFeed?.businessSetup === undefined ? null : new BusinessSetupPuller(transport, branchFeed.businessSetup);
  const pullBoth = async (): Promise<{ readonly failure: Error | null }> => {
    const catalog = await puller.pullAll();
    const branch = branchPuller === null ? null : await branchPuller.pullAll();
    if (branch?.failure) {
      console.warn(`Branch updates are waiting: ${branch.failure.message}`);
    }
    const setupFailure = setupPuller === null ? null : await setupPuller.pull();
    if (setupFailure !== null) {
      console.warn(`The setup of the modules is waiting: ${setupFailure.message}`);
    }
    return catalog;
  };
  const pullLoop = new SyncScheduler({
    synchronizer: { pushPending: pullBoth },
    intervalMs: DEFAULT_PULL_INTERVAL_MS,
    onRun: (outcome) => {
      if (outcome.failure !== null) {
        console.warn(`Catalog updates are waiting: ${outcome.failure.message}`);
      }
      observer.onPull?.(outcome);
    },
  });
  pusher.start();
  pullLoop.start();
  return {
    stop: () => {
      pusher.stop();
      pullLoop.stop();
    },
    nudge: () => {
      pusher.nudge();
      pullLoop.nudge();
    },
  };
}
