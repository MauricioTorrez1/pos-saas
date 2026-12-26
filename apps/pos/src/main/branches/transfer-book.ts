import type { StatementSync } from 'node:sqlite';

import type { Unit } from '@pos-saas/money';

import {
  transferStatusOf,
  type BranchInfo,
  type ReceiveTransferRequest,
  type ReceiveTransferResult,
  type SendTransferRequest,
  type SendTransferResult,
  type TransferLineView,
  type TransfersOverview,
  type TransferSummary,
} from '../../shared/branches';
import type { LotTake } from '../../shared/traceability';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import { INSERT_STOCK_MOVEMENT_SQL, postWith } from '../inventory/stock-store';
import type { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import type { LineTrace, TraceabilityBook } from '../traceability/traceability-book';
import { wireTrace } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';

/** What the book needs from the rest of the register. */
export interface TransferDependencies {
  readonly auth: Pick<AuthService, 'currentUser'>;
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
  readonly traceability: Pick<TraceabilityBook, 'flagsOf' | 'sendTransferLineWithinTransaction' | 'receiveTransferLineWithinTransaction'>;
}

/** A transfer as the core sends it in the branch feed. */
export interface CoreTransfer {
  readonly id: string;
  readonly sourceBranchId: string;
  readonly destinationBranchId: string;
  readonly sentBy: string;
  readonly sentAt: string;
  readonly note: string | null;
  readonly receivedBy: string | null;
  readonly receivedAt: string | null;
  readonly lines: readonly {
    readonly lineId: string;
    readonly productId: string;
    readonly quantityMilli: number;
    readonly receivedMilli: number | null;
    readonly lots?: readonly LotTake[];
    readonly serials?: readonly string[];
  }[];
}

interface TransferRow {
  readonly id: string;
  readonly source_branch_id: string;
  readonly destination_branch_id: string;
  readonly sent_at: string;
  readonly note: string | null;
  readonly received_at: string | null;
}

interface LineRow {
  readonly id: string;
  readonly product_id: string;
  readonly quantity_milli: number;
  readonly trace: string;
  readonly received_milli: number | null;
  readonly product_name: string | null;
  readonly base_unit: Unit | null;
}

interface BranchRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly is_own: number;
}

const SENT_LIMIT = 50;

/**
 * The transfers of goods between the branches of the business, as this register sees them (F4-06, ADR 0151). A register of
 * the source sends without internet: the stock leaves its ledger at once, with its lots by FEFO and its serials, and the
 * operation waits in the outbox. A register of the destination receives what the branch feed brought, saying what arrived of
 * each line, and only then does the stock enter its ledger. Nothing here is ever edited; the state is computed.
 */
export class TransferBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: TransferDependencies;
  readonly #outbox: SyncOutbox;
  readonly #branches: StatementSync;
  readonly #ownBranch: StatementSync;
  readonly #transfer: StatementSync;
  readonly #incoming: StatementSync;
  readonly #sent: StatementSync;
  readonly #incomingCount: StatementSync;
  readonly #lines: StatementSync;
  readonly #product: StatementSync;
  readonly #insertTransfer: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #insertReceipt: StatementSync;
  readonly #insertReceiptLine: StatementSync;
  readonly #insertStock: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps who is signed in, the audit log, the approval of an owner and the lots and serials
   */
  constructor(store: LocalStore, tenantId: string, deps: TransferDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#branches = store.prepare('SELECT id, code, name, is_own FROM branch WHERE tenant_id = ? ORDER BY code');
    this.#ownBranch = store.prepare('SELECT id, code, name, is_own FROM branch WHERE tenant_id = ? AND is_own = 1');
    const transferColumns = `
      SELECT stock_transfer.id, source_branch_id, destination_branch_id, sent_at, stock_transfer.note, stock_transfer_receipt.received_at
      FROM stock_transfer LEFT JOIN stock_transfer_receipt ON stock_transfer_receipt.transfer_id = stock_transfer.id
    `;
    this.#transfer = store.prepare(`${transferColumns} WHERE stock_transfer.tenant_id = ? AND stock_transfer.id = ?`);
    this.#incoming = store.prepare(`
      ${transferColumns} WHERE stock_transfer.tenant_id = ? AND destination_branch_id = ? AND stock_transfer_receipt.transfer_id IS NULL
      ORDER BY sent_at
    `);
    this.#sent = store.prepare(`${transferColumns} WHERE stock_transfer.tenant_id = ? AND source_branch_id = ? ORDER BY sent_at DESC LIMIT ${SENT_LIMIT}`);
    this.#incomingCount = store.prepare(`
      SELECT count(*) AS total FROM stock_transfer
      WHERE tenant_id = ? AND destination_branch_id = ? AND id NOT IN (SELECT transfer_id FROM stock_transfer_receipt)
    `);
    this.#lines = store.prepare(`
      SELECT stock_transfer_line.id, stock_transfer_line.product_id, quantity_milli, trace, stock_transfer_receipt_line.received_milli,
        product.name AS product_name, product.base_unit
      FROM stock_transfer_line
      LEFT JOIN stock_transfer_receipt_line ON stock_transfer_receipt_line.line_id = stock_transfer_line.id
      LEFT JOIN product ON product.id = stock_transfer_line.product_id
      WHERE stock_transfer_line.tenant_id = ? AND stock_transfer_line.transfer_id = ? ORDER BY position
    `);
    this.#product = store.prepare('SELECT id, name FROM product WHERE tenant_id = ? AND id = ?');
    this.#insertTransfer = store.prepare(`
      INSERT INTO stock_transfer (id, tenant_id, source_branch_id, destination_branch_id, sent_by, note, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING
    `);
    this.#insertLine = store.prepare(`
      INSERT INTO stock_transfer_line (id, tenant_id, transfer_id, position, product_id, quantity_milli, trace) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING
    `);
    this.#insertReceipt = store.prepare(`
      INSERT INTO stock_transfer_receipt (transfer_id, tenant_id, received_by, note, received_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (transfer_id) DO NOTHING
    `);
    this.#insertReceiptLine = store.prepare(`
      INSERT INTO stock_transfer_receipt_line (line_id, tenant_id, transfer_id, received_milli) VALUES (?, ?, ?, ?)
      ON CONFLICT (line_id) DO NOTHING
    `);
    this.#insertStock = store.prepare(INSERT_STOCK_MOVEMENT_SQL);
  }

  /**
   * What the screen «Traspasos» shows: the branch of this register, where goods can go, what is on its way here and what
   * left from here.
   *
   * @returns the overview; empty lists while the core has not said the branch of this register
   */
  overview(): TransfersOverview {
    const own = this.#own();
    if (own === null) {
      return { ownBranch: null, destinations: [], incoming: [], sent: [] };
    }
    const names = this.#branchNames();
    return {
      ownBranch: own,
      destinations: this.#allBranches().filter((branch) => !branch.isOwn),
      incoming: (this.#incoming.all(this.#tenantId, own.id) as unknown as TransferRow[]).map((row) => this.#summary(row, names)),
      sent: (this.#sent.all(this.#tenantId, own.id) as unknown as TransferRow[]).map((row) => this.#summary(row, names)),
    };
  }

  /**
   * How many transfers wait to be received in this branch.
   *
   * @returns the count, 0 while the branch is unknown
   */
  incomingCount(): number {
    const own = this.#own();
    return own === null ? 0 : (this.#incomingCount.get(this.#tenantId, own.id) as unknown as { total: number }).total;
  }

  /**
   * Sends goods to another branch. A cashier needs the PIN of an owner. The stock, the lots and the serials leave this
   * register in the same transaction as the operation that tells the core, so a sale can never take what already left.
   *
   * @param request where the goods go and what leaves
   * @returns the transfer, or why it was not sent
   */
  send(request: SendTransferRequest): SendTransferResult {
    const user = this.#signedIn();
    const own = this.#own();
    if (own === null) {
      return { status: 'no_branch' };
    }
    if (request.destinationBranchId === own.id || !this.#allBranches().some((branch) => branch.id === request.destinationBranchId)) {
      return { status: 'unknown_destination' };
    }
    for (const line of request.lines) {
      const product = this.#product.get(this.#tenantId, line.productId) as unknown as { name: string } | undefined;
      if (product === undefined) {
        return { status: 'product_not_found', productId: line.productId };
      }
      if (this.#deps.traceability.flagsOf(line.productId).tracking === 'serial' && line.quantityMilli % 1000 !== 0) {
        return { status: 'not_enough_serials', productName: product.name };
      }
    }
    const transferId = uuidV7();
    const approval = this.#deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'stock_transfer.send_denied',
      entity: 'stock_transfer',
      entityId: transferId,
      deniedDetail: `tried to send ${request.lines.length} lines to another branch`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    try {
      this.#store.transaction(() => this.#writeSent(transferId, own.id, user.id, approval.ownerId, request));
    } catch (error) {
      if (error instanceof MissingSerials) {
        return { status: 'not_enough_serials', productName: error.productName };
      }
      throw error;
    }
    return { status: 'sent', transfer: this.#find(transferId)! };
  }

  /** Writes a sent transfer, its stock, lots and serials and its operation. Throws `MissingSerials` to undo it all. */
  #writeSent(transferId: string, ownBranchId: string, userId: string, ownerId: string, request: SendTransferRequest): void {
    {
      const now = new Date().toISOString();
      this.#insertTransfer.run(transferId, this.#tenantId, ownBranchId, request.destinationBranchId, userId, request.note, now);
      const wireLines: Record<string, unknown>[] = [];
      for (const [index, line] of request.lines.entries()) {
        const lineId = uuidV7();
        const { tracking } = this.#deps.traceability.flagsOf(line.productId);
        const trace = this.#deps.traceability.sendTransferLineWithinTransaction(lineId, line.productId, line.quantityMilli, now, line.serialNumbers);
        if (tracking === 'serial' && trace.serials.length !== line.quantityMilli / 1000) {
          const product = this.#product.get(this.#tenantId, line.productId) as unknown as { name: string };
          throw new MissingSerials(product.name);
        }
        this.#insertLine.run(lineId, this.#tenantId, transferId, index + 1, line.productId, line.quantityMilli, JSON.stringify(trace));
        postWith(this.#insertStock, this.#tenantId, [{ productId: line.productId, type: 'transfer_out', quantityMilli: -line.quantityMilli, source: 'transfer_sent', sourceId: lineId }]);
        wireLines.push({ lineId, productId: line.productId, quantityMilli: line.quantityMilli, ...wireTrace(trace, tracking) });
      }
      this.#deps.audit.record({
        userId,
        action: 'stock_transfer.sent',
        entity: 'stock_transfer',
        entityId: transferId,
        detail: `${request.lines.length} lines to ${request.destinationBranchId}; approved by ${ownerId}`,
      });
      this.#outbox.enqueue(
        'stock.transfer_sent',
        {
          transferId,
          sourceBranchId: ownBranchId,
          destinationBranchId: request.destinationBranchId,
          sentBy: userId,
          ...(ownerId === userId ? {} : { authorizedBy: ownerId }),
          note: request.note,
          lines: wireLines,
        },
        now,
      );
    }
  }

  /**
   * Receives a transfer that is on its way to this branch: what arrived of each line enters the stock, with its lots and
   * serials, and the operation tells the core. A line that is not listed arrived with nothing.
   *
   * @param request the transfer and what arrived
   * @returns the received transfer, or why it was not received
   */
  receive(request: ReceiveTransferRequest): ReceiveTransferResult {
    const user = this.#signedIn();
    const row = this.#transfer.get(this.#tenantId, request.transferId) as unknown as TransferRow | undefined;
    if (row === undefined) {
      return { status: 'not_found' };
    }
    if (row.received_at !== null) {
      return { status: 'already_received' };
    }
    if (row.destination_branch_id !== this.#own()?.id) {
      return { status: 'not_for_this_branch' };
    }
    const arrived = new Map(request.lines.map((line) => [line.lineId, line.receivedMilli]));
    this.#store.transaction(() => {
      const now = new Date().toISOString();
      this.#insertReceipt.run(request.transferId, this.#tenantId, user.id, request.note, now);
      const wireLines: Record<string, unknown>[] = [];
      for (const line of this.#lines.all(this.#tenantId, request.transferId) as unknown as LineRow[]) {
        const receivedMilli = Math.min(arrived.get(line.id) ?? 0, line.quantity_milli);
        this.#insertReceiptLine.run(line.id, this.#tenantId, request.transferId, receivedMilli);
        const { tracking } = this.#deps.traceability.flagsOf(line.product_id);
        const sent = JSON.parse(line.trace) as LineTrace;
        const trace = this.#deps.traceability.receiveTransferLineWithinTransaction(line.id, line.product_id, sent, receivedMilli, now);
        if (receivedMilli > 0) {
          postWith(this.#insertStock, this.#tenantId, [{ productId: line.product_id, type: 'transfer_in', quantityMilli: receivedMilli, source: 'transfer_received', sourceId: line.id }]);
        }
        wireLines.push({ lineId: line.id, receivedMilli, ...(receivedMilli > 0 ? wireTrace(trace, tracking) : {}) });
      }
      this.#deps.audit.record({
        userId: user.id,
        action: 'stock_transfer.received',
        entity: 'stock_transfer',
        entityId: request.transferId,
        detail: wireLines.map((line) => `${String(line.lineId)}: ${String(line.receivedMilli)}`).join(', '),
      });
      this.#outbox.enqueue('stock.transfer_received', { transferId: request.transferId, receivedBy: user.id, note: request.note, lines: wireLines }, now);
    });
    return { status: 'received', transfer: this.#find(request.transferId)! };
  }

  /**
   * Writes the branch of this register and every branch of the business, as the branch feed says them. The caller holds
   * the transaction of the page.
   *
   * @param own the branch of this register
   * @param branches every branch of the business
   * @param at when the core said it
   */
  saveDirectoryWithinTransaction(own: Omit<BranchInfo, 'isOwn'>, branches: readonly Omit<BranchInfo, 'isOwn'>[], at: string): void {
    this.#store.prepare('DELETE FROM branch WHERE tenant_id = ?').run(this.#tenantId);
    const insert = this.#store.prepare('INSERT INTO branch (id, tenant_id, code, name, is_own, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const branch of branches) {
      insert.run(branch.id, this.#tenantId, branch.code, branch.name, branch.id === own.id ? 1 : 0, at);
    }
    if (!branches.some((branch) => branch.id === own.id)) {
      insert.run(own.id, this.#tenantId, own.code, own.name, 1, at);
    }
  }

  /**
   * Writes a transfer that the branch feed brought: a transfer sent by another register of the source shows up here as
   * sent, and its receipt when the destination got it. What this register already has stays; its own transfers coming
   * back change nothing. The stock of this register does not move: only the register that sends or receives moves its own
   * ledger (ADR 0151). The caller holds the transaction of the page.
   *
   * @param transfer the whole transfer, as the core has it now
   */
  applyFromCoreWithinTransaction(transfer: CoreTransfer): void {
    this.#insertTransfer.run(transfer.id, this.#tenantId, transfer.sourceBranchId, transfer.destinationBranchId, transfer.sentBy, transfer.note, transfer.sentAt);
    for (const [index, line] of transfer.lines.entries()) {
      const trace: LineTrace = { lots: line.lots ?? [], serials: line.serials ?? [] };
      this.#insertLine.run(line.lineId, this.#tenantId, transfer.id, index + 1, line.productId, line.quantityMilli, JSON.stringify(trace));
    }
    if (transfer.receivedAt !== null && transfer.receivedBy !== null) {
      this.#insertReceipt.run(transfer.id, this.#tenantId, transfer.receivedBy, null, transfer.receivedAt);
      for (const line of transfer.lines) {
        this.#insertReceiptLine.run(line.lineId, this.#tenantId, transfer.id, line.receivedMilli ?? 0);
      }
    }
  }

  #find(transferId: string): TransferSummary | null {
    const row = this.#transfer.get(this.#tenantId, transferId) as unknown as TransferRow | undefined;
    return row === undefined ? null : this.#summary(row, this.#branchNames());
  }

  #summary(row: TransferRow, names: Map<string, string>): TransferSummary {
    const lines = (this.#lines.all(this.#tenantId, row.id) as unknown as LineRow[]).map((line): TransferLineView => {
      const trace = JSON.parse(line.trace) as LineTrace;
      return {
        lineId: line.id,
        productId: line.product_id,
        productName: line.product_name ?? 'Producto que esta caja no tiene',
        unit: line.base_unit ?? 'piece',
        quantityMilli: line.quantity_milli,
        receivedMilli: row.received_at === null ? null : (line.received_milli ?? 0),
        lots: trace.lots,
        serials: trace.serials,
      };
    });
    return {
      id: row.id,
      sourceBranch: { id: row.source_branch_id, name: names.get(row.source_branch_id) ?? 'Otra sucursal' },
      destinationBranch: { id: row.destination_branch_id, name: names.get(row.destination_branch_id) ?? 'Otra sucursal' },
      sentAt: row.sent_at,
      note: row.note,
      status: transferStatusOf(lines),
      receivedAt: row.received_at,
      lines,
    };
  }

  #own(): BranchInfo | null {
    const row = this.#ownBranch.get(this.#tenantId) as unknown as BranchRow | undefined;
    return row === undefined ? null : toBranch(row);
  }

  #allBranches(): BranchInfo[] {
    return (this.#branches.all(this.#tenantId) as unknown as BranchRow[]).map(toBranch);
  }

  #branchNames(): Map<string, string> {
    return new Map(this.#allBranches().map((branch) => [branch.id, branch.name]));
  }

  #signedIn(): NonNullable<ReturnType<AuthService['currentUser']>> {
    const user = this.#deps.auth.currentUser();
    if (user === null) {
      throw new Error('Transfers need a person signed in');
    }
    return user;
  }
}

/** A serialized line has fewer pieces with a serial in the store than it sends; the transaction is undone. */
class MissingSerials extends Error {
  constructor(readonly productName: string) {
    super(`Not enough serials of ${productName} in the store`);
    this.name = 'MissingSerials';
  }
}

function toBranch(row: BranchRow): BranchInfo {
  return { id: row.id, code: row.code, name: row.name, isOwn: row.is_own === 1 };
}
