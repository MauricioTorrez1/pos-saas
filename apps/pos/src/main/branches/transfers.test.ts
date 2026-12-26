import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { transferStatusOf } from '../../shared/branches';
import { StockStore } from '../inventory/stock-store';
import { LocalStore } from '../local-store/local-store';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { registerIdOf } from '../sync/register-identity';
import { SyncOutbox } from '../sync/sync-outbox';
import { SyncProtocolError } from '../sync/sync-protocol';
import { SyncTransportError } from '../sync/sync-transport';
import { TraceabilityBook } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';
import { parseBranchFeedResponse, type BranchFeedPage } from './branch-feed-protocol';
import { BranchFeedApplier, BranchFeedPuller } from './branch-feed-puller';
import { TransferBook } from './transfer-book';
import { parseReceiveTransferRequest, parseSendTransferRequest } from './transfers-ipc';
import type { ApprovalRequest } from '../auth/owner-gate';

const require = createRequire(import.meta.url);
const TENANT = 'tenant-a';
const OWNER: UserSummary = { id: uuidV7(), name: 'Dueña', role: 'owner' };
const CASHIER: UserSummary = { id: uuidV7(), name: 'Ana', role: 'cashier' };
const MAIN = { id: uuidV7(), code: 'MATRIZ', name: 'Sucursal principal' };
const NORTH = { id: uuidV7(), code: 'NORTE', name: 'Sucursal norte' };

let directory: string;
let store: LocalStore;
let traceability: TraceabilityBook;
let transfers: TransferBook;
let applier: BranchFeedApplier;
let user: UserSummary;
let audited: string[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'transfers-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  user = OWNER;
  audited = [];
  const deps = {
    auth: { currentUser: () => user },
    audit: { record: (entry: { action: string }) => audited.push(entry.action) },
    gate: {
      authorize: (request: ApprovalRequest) =>
        request.user.role === 'owner' ? { ownerId: request.user.id } : request.ownerPin === '1234' ? { ownerId: OWNER.id } : { status: 'authorization_required' as const },
    },
  };
  traceability = new TraceabilityBook(store, TENANT, deps);
  transfers = new TransferBook(store, TENANT, { ...deps, traceability });
  applier = new BranchFeedApplier(store, TENANT, transfers, traceability);
});

afterEach(() => {
  try {
    const operations = new SyncOutbox(store, TENANT).pending(500).map(({ attempts: _attempts, ...operation }) => operation);
    if (operations.length > 0) {
      expect(contractErrorsOfPushRequest({ registerId: registerIdOf(store, TENANT), operations })).toEqual([]);
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function addProduct(name: string, tracking: 'none' | 'lot' | 'serial' = 'none', unit = 'piece'): string {
  const id = uuidV7();
  store.transaction((connection) => {
    connection
      .prepare(`INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, stock_tracking) VALUES (?, ?, ?, ?, 100000, 'rate', 1600, ?)`)
      .run(id, TENANT, name, unit, tracking);
  });
  return id;
}

function stockOf(productId: string): number {
  return new StockStore(store, TENANT).levelOf(productId);
}

function receiveGoods(productId: string, quantityMilli: number, lots: { code: string; expiresOn: string | null; quantityMilli: number }[] = [], serials: string[] = []): void {
  const lineId = uuidV7();
  store.transaction(() => {
    new StockStore(store, TENANT).postWithinTransaction([{ productId, type: 'purchase', quantityMilli, source: 'purchase_receipt_line', sourceId: lineId }]);
    traceability.receiveWithinTransaction(lineId, productId, lots, serials, new Date().toISOString());
  });
}

function page(own: typeof MAIN, changes: BranchFeedPage['changes'] = [], nextCursor = '0'): BranchFeedPage {
  return { branch: own, branches: [MAIN, NORTH], changes, nextCursor, hasMore: false };
}

function operations(type: string): Record<string, unknown>[] {
  return new SyncOutbox(store, TENANT)
    .pending(500)
    .filter((operation) => operation.type === type)
    .map((operation) => operation.payload as Record<string, unknown>);
}

describe('a register without its branch', () => {
  it('shows nothing and cannot send until the branch feed says its branch', () => {
    const cement = addProduct('Cemento');

    expect(transfers.overview()).toEqual({ ownBranch: null, destinations: [], incoming: [], sent: [] });
    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: cement, quantityMilli: 1000 }] })).toEqual({ status: 'no_branch' });
    expect(transfers.incomingCount()).toBe(0);
  });
});

describe('sending', () => {
  beforeEach(() => {
    applier.apply(page(MAIN));
  });

  it('takes the stock out at once and queues the operation for the core', () => {
    const cement = addProduct('Cemento');
    receiveGoods(cement, 10_000);

    const result = transfers.send({ destinationBranchId: NORTH.id, note: ' Para la obra ', lines: [{ productId: cement, quantityMilli: 4_000 }] });

    expect(result.status).toBe('sent');
    expect(stockOf(cement)).toBe(6_000);
    const [sent] = operations('stock.transfer_sent');
    expect(sent).toMatchObject({ sourceBranchId: MAIN.id, destinationBranchId: NORTH.id, sentBy: OWNER.id, note: ' Para la obra ' });
    expect(sent).not.toHaveProperty('authorizedBy');
    expect(transfers.overview().sent).toHaveLength(1);
    expect(transfers.overview().sent[0]!.status).toBe('sent');
    expect(audited).toContain('stock_transfer.sent');
  });

  it('asks a cashier for the PIN of the owner and names the owner who approved', () => {
    const cement = addProduct('Cemento');
    receiveGoods(cement, 10_000);
    user = CASHIER;

    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: cement, quantityMilli: 1_000 }] })).toEqual({ status: 'authorization_required' });
    expect(stockOf(cement)).toBe(10_000);

    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: cement, quantityMilli: 1_000 }], ownerPin: '1234' }).status).toBe('sent');
    expect(operations('stock.transfer_sent')[0]).toMatchObject({ sentBy: CASHIER.id, authorizedBy: OWNER.id });
  });

  it('refuses its own branch, an unknown one and a product it does not have', () => {
    const cement = addProduct('Cemento');

    expect(transfers.send({ destinationBranchId: MAIN.id, note: null, lines: [{ productId: cement, quantityMilli: 1_000 }] })).toEqual({ status: 'unknown_destination' });
    expect(transfers.send({ destinationBranchId: uuidV7(), note: null, lines: [{ productId: cement, quantityMilli: 1_000 }] })).toEqual({ status: 'unknown_destination' });
    const missing = uuidV7();
    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: missing, quantityMilli: 1_000 }] })).toEqual({ status: 'product_not_found', productId: missing });
  });

  it('takes lots by FEFO and serials from the store, and undoes all of it when serials are missing', () => {
    const paint = addProduct('Pintura', 'lot');
    const drill = addProduct('Taladro', 'serial');
    receiveGoods(paint, 5_000, [
      { code: 'TARDE', expiresOn: '2099-09-01', quantityMilli: 3_000 },
      { code: 'PRONTO', expiresOn: '2099-01-10', quantityMilli: 2_000 },
    ]);
    receiveGoods(drill, 1_000, [], ['TP-0001']);

    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: paint, quantityMilli: 3_000 }, { productId: drill, quantityMilli: 2_000 }] })).toEqual({
      status: 'not_enough_serials',
      productName: 'Taladro',
    });
    expect(stockOf(paint)).toBe(5_000);
    expect(traceability.lotTotalOf(paint)).toBe(5_000);

    expect(transfers.send({ destinationBranchId: NORTH.id, note: null, lines: [{ productId: paint, quantityMilli: 3_000 }, { productId: drill, quantityMilli: 1_000 }] }).status).toBe('sent');

    const [sent] = operations('stock.transfer_sent');
    const [paintLine, drillLine] = sent!.lines as { lots?: { code: string; quantityMilli: number }[]; serials?: string[] }[];
    expect(paintLine!.lots!.map((lot) => [lot.code, lot.quantityMilli])).toEqual([
      ['PRONTO', 2_000],
      ['TARDE', 1_000],
    ]);
    expect(drillLine!.serials).toEqual(['TP-0001']);
    expect(traceability.serialCountOf(drill)).toBe(0);
    expect(traceability.checkSerial(drill, 'TP-0001')).toEqual({ status: 'sold' });
  });
});

describe('receiving', () => {
  const transferId = uuidV7();
  const lineId = uuidV7();
  let cement: string;

  beforeEach(() => {
    cement = addProduct('Cemento', 'none', 'kilogram');
    applier.apply(
      page(NORTH, [
        {
          seq: 1,
          entityType: 'stock_transfer',
          entityId: transferId,
          payload: {
            id: transferId,
            sourceBranchId: MAIN.id,
            destinationBranchId: NORTH.id,
            sentBy: OWNER.id,
            sentAt: '2026-12-20T16:00:00.000Z',
            note: null,
            receivedBy: null,
            receivedAt: null,
            lines: [{ lineId, productId: cement, quantityMilli: 5_000, receivedMilli: null }],
          },
        },
      ], '1'),
    );
  });

  it('shows what is on its way and puts into the stock only what arrived', () => {
    expect(transfers.incomingCount()).toBe(1);
    expect(transfers.overview().incoming[0]!.sourceBranch.name).toBe('Sucursal principal');

    const result = transfers.receive({ transferId, note: 'Llegó un bulto roto', lines: [{ lineId, receivedMilli: 4_500 }] });

    expect(result.status === 'received' && result.transfer.status).toBe('received_with_differences');
    expect(stockOf(cement)).toBe(4_500);
    expect(transfers.incomingCount()).toBe(0);
    expect(operations('stock.transfer_received')[0]).toMatchObject({ transferId, receivedBy: OWNER.id, lines: [{ lineId, receivedMilli: 4_500 }] });
    expect(transfers.receive({ transferId, note: null, lines: [{ lineId, receivedMilli: 5_000 }] })).toEqual({ status: 'already_received' });
  });

  it('does not receive a transfer of another branch or one it does not know', () => {
    applier.apply(page(MAIN, [], '1'));

    expect(transfers.receive({ transferId, note: null, lines: [{ lineId, receivedMilli: 5_000 }] })).toEqual({ status: 'not_for_this_branch' });
    expect(transfers.receive({ transferId: uuidV7(), note: null, lines: [] })).toEqual({ status: 'not_found' });
  });

  it('sees the receipt of another register of the branch without moving its own stock', () => {
    applier.apply(
      page(NORTH, [
        {
          seq: 2,
          entityType: 'stock_transfer',
          entityId: transferId,
          payload: {
            id: transferId,
            sourceBranchId: MAIN.id,
            destinationBranchId: NORTH.id,
            sentBy: OWNER.id,
            sentAt: '2026-12-20T16:00:00.000Z',
            note: null,
            receivedBy: CASHIER.id,
            receivedAt: '2026-12-21T10:00:00.000Z',
            lines: [{ lineId, productId: cement, quantityMilli: 5_000, receivedMilli: 5_000 }],
          },
        },
      ], '2'),
    );

    expect(transfers.incomingCount()).toBe(0);
    expect(stockOf(cement)).toBe(0);
    expect(applier.currentCursor()).toBe('2');
  });
});

describe('the branch feed', () => {
  it('brings the lots and serials of the other registers, and its own coming back changes nothing', () => {
    const paint = addProduct('Pintura', 'lot');
    const drill = addProduct('Taladro', 'serial');
    receiveGoods(paint, 2_000, [{ code: 'L-12', expiresOn: '2099-01-10', quantityMilli: 2_000 }]);
    const ownLot = traceability.lotsOf(paint)[0]!;
    const saleLine = uuidV7();

    applier.apply(
      page(MAIN, [
        {
          seq: 1,
          entityType: 'lot_movement',
          entityId: uuidV7(),
          payload: { lotId: uuidV7(), productId: paint, code: 'L-12', expiresOn: '2099-01-10', kind: 'sale', quantityMilli: -500, source: 'sale_line', sourceId: saleLine, occurredAt: '2026-12-20T16:00:00.000Z' },
        },
        {
          seq: 2,
          entityType: 'serial_movement',
          entityId: uuidV7(),
          payload: { serialId: uuidV7(), productId: drill, serialNumber: 'TP-0009', kind: 'registration', source: 'registration', sourceId: uuidV7(), occurredAt: '2026-12-20T16:00:00.000Z' },
        },
      ], '2'),
    );
    applier.apply(
      page(MAIN, [
        {
          seq: 3,
          entityType: 'lot_movement',
          entityId: uuidV7(),
          payload: { lotId: uuidV7(), productId: paint, code: 'L-12', expiresOn: '2099-01-10', kind: 'sale', quantityMilli: -500, source: 'sale_line', sourceId: saleLine, occurredAt: '2026-12-20T16:00:00.000Z' },
        },
      ], '3'),
    );

    expect(traceability.lotsOf(paint)).toEqual([{ ...ownLot, quantityMilli: 1_500 }]);
    expect(traceability.serialCountOf(drill)).toBe(1);
    expect(applier.currentCursor()).toBe('3');
  });

  it('a core without the branch feed is not a failure, and a core that went back starts the cursor over', async () => {
    const notYet = new BranchFeedPuller(applier, { pullBranch: () => Promise.reject(new SyncTransportError('The core answered 404', 404)) });
    expect((await notYet.pullAll()).failure).toBeNull();

    applier.apply(page(MAIN, [], '7'));
    const restored = new BranchFeedPuller(applier, { pullBranch: () => Promise.reject(new SyncTransportError('The core answered 409', 409)) });
    expect((await restored.pullAll()).failure).not.toBeNull();
    expect(applier.currentCursor()).toBe('0');
  });
});

describe('the branch pull cases shared with the core', () => {
  interface Cases {
    readonly responses: { name: string; response: unknown }[];
    readonly response_rejections: { name: string; response: unknown }[];
  }
  const CASES = JSON.parse(readFileSync(require.resolve('@pos-saas/contracts/cases/sync-branch-pull.json'), 'utf-8')) as Cases;

  it.each(CASES.responses.map((entry) => [entry.name, entry.response] as const))('the register accepts: %s', (_name, response) => {
    expect(parseBranchFeedResponse(response).nextCursor).toBe((response as { nextCursor: string }).nextCursor);
  });

  it.each(CASES.response_rejections.map((entry) => [entry.name, entry.response] as const))('the register refuses: %s', (_name, response) => {
    expect(() => parseBranchFeedResponse(response)).toThrow(SyncProtocolError);
  });
});

describe('what crosses the bridge', () => {
  it('checks a transfer to send and one to receive', () => {
    const productId = uuidV7();
    expect(parseSendTransferRequest({ destinationBranchId: NORTH.id, note: '  ', lines: [{ productId, quantityMilli: 1_000 }] })).toEqual({
      destinationBranchId: NORTH.id,
      note: null,
      lines: [{ productId, quantityMilli: 1_000 }],
    });
    expect(() => parseSendTransferRequest({ destinationBranchId: NORTH.id, note: null, lines: [] })).toThrow(TypeError);
    expect(() =>
      parseSendTransferRequest({ destinationBranchId: NORTH.id, note: null, lines: [{ productId, quantityMilli: 1_000 }, { productId, quantityMilli: 2_000 }] }),
    ).toThrow(TypeError);
    expect(() => parseReceiveTransferRequest({ transferId: uuidV7(), note: null, lines: [{ lineId: uuidV7(), receivedMilli: -1 }] })).toThrow(TypeError);
  });

  it('computes the state from what was sent and what arrived', () => {
    expect(transferStatusOf([{ quantityMilli: 1_000, receivedMilli: null }])).toBe('sent');
    expect(transferStatusOf([{ quantityMilli: 1_000, receivedMilli: 1_000 }])).toBe('received');
    expect(transferStatusOf([{ quantityMilli: 1_000, receivedMilli: 0 }])).toBe('received_with_differences');
  });
});
