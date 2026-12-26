import type { LotTake } from '../../shared/traceability';
import { MAX_PULL_PAGE_SIZE } from '../sync/pull-protocol';
import { SyncProtocolError } from '../sync/sync-protocol';
import type { CoreLotMovement, CoreSerialMovement } from '../traceability/traceability-book';
import type { CoreTransfer } from './transfer-book';

/** A branch as the branch feed names it. */
export interface FeedBranch {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** One change of the branch feed, already checked. */
export type BranchFeedChange =
  | { readonly seq: number; readonly entityType: 'stock_transfer'; readonly entityId: string; readonly payload: CoreTransfer }
  | { readonly seq: number; readonly entityType: 'lot_movement'; readonly entityId: string; readonly payload: CoreLotMovement }
  | { readonly seq: number; readonly entityType: 'serial_movement'; readonly entityId: string; readonly payload: CoreSerialMovement };

/** One page of `GET /sync/branch-pull` (ADR 0151). */
export interface BranchFeedPage {
  readonly branch: FeedBranch;
  readonly branches: readonly FeedBranch[];
  readonly changes: readonly BranchFeedChange[];
  readonly nextCursor: string;
  readonly hasMore: boolean;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TIMESTAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$/;
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CURSOR = /^(0|[1-9][0-9]{0,15})$/;
const BRANCH_CODE = /^[A-Z0-9]{1,10}$/;
const LOT_KINDS = ['receipt', 'registration', 'sale', 'return', 'write_off', 'transfer_out', 'transfer_in'] as const;
const SERIAL_KINDS = ['receipt', 'registration', 'sale', 'return', 'transfer_out', 'transfer_in'] as const;
const LOT_SOURCES = ['sale_line', 'return_line', 'receipt_line', 'registration', 'adjustment', 'transfer_sent', 'transfer_received'];
const SERIAL_SOURCES = ['sale_line', 'return_line', 'receipt_line', 'registration', 'transfer_sent', 'transfer_received'];
const STATUSES = ['sent', 'received', 'received_with_differences'];
const MAX_QUANTITY = 100_000_000;

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SyncProtocolError(`${where} is not an object`);
  }
  return value as Record<string, unknown>;
}

function matching(value: unknown, pattern: RegExp, where: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new SyncProtocolError(`${where} is not valid`);
  }
  return value;
}

function nullable<T>(value: unknown, read: (present: unknown) => T): T | null {
  return value === null ? null : read(value);
}

function text(value: unknown, where: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new SyncProtocolError(`${where} is not a text of 1 to ${maxLength} characters`);
  }
  return value;
}

function integer(value: unknown, where: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new SyncProtocolError(`${where} is not a whole number from ${min} to ${max}`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly string[], where: string): T {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new SyncProtocolError(`${where} is not one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function parseBranch(value: unknown): FeedBranch {
  const body = record(value, 'a branch');
  return { id: matching(body.id, UUID_V7, 'a branch id'), code: matching(body.code, BRANCH_CODE, 'a branch code'), name: text(body.name, 'a branch name', 80) };
}

function parseLotTake(value: unknown): LotTake {
  const body = record(value, 'a lot of a transfer');
  return {
    lotId: matching(body.lotId, UUID_V7, 'lotId'),
    code: text(body.code, 'a lot code', 40),
    expiresOn: nullable(body.expiresOn, (day) => matching(day, DAY, 'expiresOn')),
    quantityMilli: integer(body.quantityMilli, 'the quantity of a lot', 1, MAX_QUANTITY),
  };
}

function parseTransfer(id: string, value: unknown): CoreTransfer {
  const body = record(value, 'a transfer');
  const status = oneOf(body.status, STATUSES, 'status');
  const receivedBy = nullable(body.receivedBy, (who) => matching(who, UUID_V7, 'receivedBy'));
  const receivedAt = nullable(body.receivedAt, (when) => matching(when, TIMESTAMP, 'receivedAt'));
  if ((status === 'sent') !== (receivedBy === null) || (status === 'sent') !== (receivedAt === null)) {
    throw new SyncProtocolError('a received transfer says who received it and when, and one on its way does not');
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 200) {
    throw new SyncProtocolError('a transfer has 1 to 200 lines');
  }
  return {
    id,
    sourceBranchId: matching(body.sourceBranchId, UUID_V7, 'sourceBranchId'),
    destinationBranchId: matching(body.destinationBranchId, UUID_V7, 'destinationBranchId'),
    sentBy: matching(body.sentBy, UUID_V7, 'sentBy'),
    sentAt: matching(body.sentAt, TIMESTAMP, 'sentAt'),
    note: nullable(body.note, (note) => text(note, 'note', 500)),
    receivedBy,
    receivedAt,
    lines: body.lines.map((entry) => {
      const line = record(entry, 'a line of a transfer');
      return {
        lineId: matching(line.lineId, UUID_V7, 'lineId'),
        productId: matching(line.productId, UUID_V7, 'productId'),
        quantityMilli: integer(line.quantityMilli, 'quantityMilli', 1, MAX_QUANTITY),
        receivedMilli: nullable(line.receivedMilli, (milli) => integer(milli, 'receivedMilli', 0, MAX_QUANTITY)),
        ...(line.lots === undefined ? {} : { lots: arrayOf(line.lots, 'lots').map(parseLotTake) }),
        ...(line.serials === undefined ? {} : { serials: arrayOf(line.serials, 'serials').map((serial) => text(serial, 'a serial', 60)) }),
      };
    }),
  };
}

function arrayOf(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) {
    throw new SyncProtocolError(`${where} is not a list of 1 to 500`);
  }
  return value;
}

function parseLotMovement(value: unknown): CoreLotMovement {
  const body = record(value, 'a lot movement');
  const quantityMilli = integer(body.quantityMilli, 'quantityMilli', -MAX_QUANTITY, MAX_QUANTITY);
  if (quantityMilli === 0) {
    throw new SyncProtocolError('a lot movement of zero');
  }
  return {
    lotId: matching(body.lotId, UUID_V7, 'lotId'),
    productId: matching(body.productId, UUID_V7, 'productId'),
    code: text(body.code, 'a lot code', 40),
    expiresOn: nullable(body.expiresOn, (day) => matching(day, DAY, 'expiresOn')),
    kind: oneOf(body.kind, LOT_KINDS, 'kind'),
    quantityMilli,
    source: oneOf(body.source, LOT_SOURCES, 'source'),
    sourceId: matching(body.sourceId, UUID_V7, 'sourceId'),
    occurredAt: matching(body.occurredAt, TIMESTAMP, 'occurredAt'),
  };
}

function parseSerialMovement(value: unknown): CoreSerialMovement {
  const body = record(value, 'a serial movement');
  return {
    serialId: matching(body.serialId, UUID_V7, 'serialId'),
    productId: matching(body.productId, UUID_V7, 'productId'),
    serialNumber: text(body.serialNumber, 'serialNumber', 60),
    kind: oneOf(body.kind, SERIAL_KINDS, 'kind'),
    source: oneOf(body.source, SERIAL_SOURCES, 'source'),
    sourceId: matching(body.sourceId, UUID_V7, 'sourceId'),
    occurredAt: matching(body.occurredAt, TIMESTAMP, 'occurredAt'),
  };
}

function parseChange(value: unknown): BranchFeedChange {
  const body = record(value, 'a change');
  const seq = integer(body.seq, 'seq', 1, Number.MAX_SAFE_INTEGER);
  const entityId = matching(body.entityId, UUID_V7, 'entityId');
  if (body.deleted !== false) {
    throw new SyncProtocolError('the branch feed never deletes');
  }
  if (body.schemaVersion !== 1) {
    throw new SyncProtocolError('an unknown schema version');
  }
  matching(body.changedAt, TIMESTAMP, 'changedAt');
  const entityType = oneOf<BranchFeedChange['entityType']>(body.entityType, ['stock_transfer', 'lot_movement', 'serial_movement'], 'entityType');
  if (entityType === 'stock_transfer') {
    return { seq, entityType, entityId, payload: parseTransfer(entityId, body.payload) };
  }
  if (entityType === 'lot_movement') {
    return { seq, entityType, entityId, payload: parseLotMovement(body.payload) };
  }
  return { seq, entityType, entityId, payload: parseSerialMovement(body.payload) };
}

/**
 * Checks a page of the branch feed before the register applies any of it (ADR 0151). One bad change, or one of a kind the
 * register does not know, makes the whole page unusable: skipping it would lose it once the cursor moves past it.
 *
 * @param body the parsed JSON of the answer
 * @returns the same page, now typed
 * @throws SyncProtocolError if the shape, a value or the order of the changes is wrong
 */
export function parseBranchFeedResponse(body: unknown): BranchFeedPage {
  const page = record(body, 'the answer');
  if (!Array.isArray(page.branches) || page.branches.length === 0 || page.branches.length > 500) {
    throw new SyncProtocolError('it has no list of branches');
  }
  if (!Array.isArray(page.changes) || page.changes.length > MAX_PULL_PAGE_SIZE) {
    throw new SyncProtocolError(`it has no list of at most ${MAX_PULL_PAGE_SIZE} changes`);
  }
  const nextCursor = matching(page.nextCursor, CURSOR, 'nextCursor');
  if (typeof page.hasMore !== 'boolean') {
    throw new SyncProtocolError('it does not say whether there is more');
  }
  const changes = page.changes.map(parseChange);
  changes.forEach((change, index) => {
    if (index > 0 && change.seq <= changes[index - 1]!.seq) {
      throw new SyncProtocolError('its changes are not in ascending order');
    }
  });
  const last = changes.at(-1);
  if (last !== undefined && nextCursor !== String(last.seq)) {
    throw new SyncProtocolError('its nextCursor is not the number of its last change');
  }
  return { branch: parseBranch(page.branch), branches: page.branches.map(parseBranch), changes, nextCursor, hasMore: page.hasMore };
}
