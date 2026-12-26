import type { StatementSync } from 'node:sqlite';

import { quantityOf } from '@pos-saas/money';

import type { UserSummary } from '../../shared/auth';
import {
  costChangeBasisPoints,
  formatReceiptFolio,
  MAX_DOCUMENT_FOLIO_LENGTH,
  receivedStateOf,
  type ReceiptDifference,
  type ReceiptLineRequest,
  type ReceiptSummary,
  type ReceivingLine,
  type ReceivingSheet,
  type ReceivingSheetResult,
  type RecordReceiptRequest,
  type RecordReceiptResult,
  type TraceProblem,
} from '../../shared/purchase-receipt';
import { formatFolio, MAX_ORDER_LINES, MAX_ORDER_QUANTITY_MILLI, MAX_ORDER_UNIT_COST_E6, orderLineCents, type PurchaseOrder } from '../../shared/supplier-order';
import type { StockTracking } from '../../shared/traceability';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { StockStore } from '../inventory/stock-store';
import type { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { TraceabilityBook, wireTrace } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';
import type { PayableBook } from './payable-book';
import type { PurchaseOrderService } from './purchase-order-service';

/** The source of the stock movements that a receipt posts, one per line. */
export const RECEIPT_LINE_SOURCE = 'purchase_receipt_line';

/** A line ready to write: what arrived, at what cost, and the line of the order it belongs to. */
interface PreparedReceiptLine {
  readonly id: string;
  readonly order: ReceivingLine;
  readonly quantityMilli: number;
  readonly unitCostE6: number;
  readonly lineTotalCents: number;
  readonly lots: NonNullable<ReceiptLineRequest['lots']>;
  readonly serials: NonNullable<ReceiptLineRequest['serials']>;
}

/**
 * Receiving goods against a sent order (F2-13, ADR 0090). A receipt says what arrived of each line, at what real cost before
 * VAT, and with which invoice or delivery note; several receipts can go against one order. Each line posts a `purchase`
 * movement with its cost in the same transaction as the receipt, its audit entry and its operation for the core, so the stock
 * and the average cost follow at once and nothing is half written. Differences against the order or the document are
 * reported, never refused: what came is what is on the shelf. Each receipt opens what is owed for it (F2-14).
 */
export class PurchaseReceiptService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #outbox: SyncOutbox;
  readonly #orders: Pick<PurchaseOrderService, 'get'>;
  readonly #stock: Pick<StockStore, 'postWithinTransaction'>;
  readonly #payables: Pick<PayableBook, 'openWithinTransaction'>;
  readonly #receivedByLine: StatementSync;
  readonly #receiptsOf: StatementSync;
  readonly #nextFolio: StatementSync;
  readonly #insertReceipt: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #trace: TraceabilityBook;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in, and who can approve with a PIN
   * @param audit the audit log
   * @param orders reads the orders
   * @param stock posts the movements of the ledger
   * @param payables opens what is owed for each receipt (F2-14)
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
    orders: Pick<PurchaseOrderService, 'get'>,
    stock: Pick<StockStore, 'postWithinTransaction'>,
    payables: Pick<PayableBook, 'openWithinTransaction'>,
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#orders = orders;
    this.#stock = stock;
    this.#payables = payables;
    this.#trace = new TraceabilityBook(store, tenantId);
    this.#receivedByLine = store.prepare(`
      SELECT line.order_line_number, sum(line.quantity_milli) AS received_milli
      FROM purchase_receipt_line AS line JOIN purchase_receipt AS receipt ON receipt.id = line.receipt_id
      WHERE receipt.tenant_id = ? AND receipt.order_id = ?
      GROUP BY line.order_line_number
    `);
    this.#receiptsOf = store.prepare(`
      SELECT receipt.id, receipt.folio, receipt.document_folio, receipt.received_at, receipt.total_cents,
        (SELECT count(*) FROM purchase_receipt_line WHERE receipt_id = receipt.id) AS line_count
      FROM purchase_receipt AS receipt WHERE receipt.tenant_id = ? AND receipt.order_id = ?
      ORDER BY receipt.folio
    `);
    this.#nextFolio = store.prepare('SELECT coalesce(max(folio), 0) + 1 AS folio FROM purchase_receipt WHERE tenant_id = ?');
    this.#insertReceipt = store.prepare(`
      INSERT INTO purchase_receipt (id, tenant_id, folio, order_id, supplier_id, supplier_name, document_folio, document_subtotal_cents, total_cents, received_by, authorized_by, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertLine = store.prepare(`
      INSERT INTO purchase_receipt_line (id, tenant_id, receipt_id, order_line_number, product_id, description, unit, quantity_milli, unit_cost_e6, line_total_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  /**
   * Reads a sent order with what already arrived of each line and the receipts recorded against it.
   *
   * @param orderId the order
   * @returns the sheet, or why there is none
   */
  sheet(orderId: string): ReceivingSheetResult {
    const order = this.#orders.get(orderId);
    if (order === null) {
      return { status: 'not_found' };
    }
    if (order.status !== 'sent') {
      return { status: 'not_sent' };
    }
    return { status: 'ready', sheet: this.#sheetOf(order) };
  }

  /**
   * Records what arrived of a sent order. The owner records it, or a cashier with the PIN of an owner. The receipt, its
   * lines, one `purchase` movement per line, the audit entry and `purchase_receipt.recorded` are written in one transaction.
   *
   * @param request the order, the document that came with the goods and what arrived of each line
   * @returns the receipt with the differences it found, or why nothing was recorded
   * @throws Error if nobody is signed in
   * @throws RangeError if a line, a quantity or a cost breaks the rules of the order
   */
  record(request: RecordReceiptRequest): RecordReceiptResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Receiving goods needs a person signed in');
    }
    const order = this.#orders.get(request.orderId);
    if (order === null) {
      return { status: 'not_found' };
    }
    if (order.status !== 'sent') {
      return { status: 'not_sent' };
    }
    if (request.lines.length === 0) {
      return { status: 'empty' };
    }
    const sheet = this.#sheetOf(order);
    const lines = prepareLines(sheet, request.lines);
    const documentFolio = documentFolioOf(request.documentFolio);
    const documentSubtotalCents = documentSubtotalOf(request.documentSubtotalCents);
    // The lots and serials are checked before anything is approved, so a mistake never leaves half a receipt (ADR 0148).
    for (const line of lines) {
      const problem = this.#trace.receiptProblem(line.order.productId, line.quantityMilli, line.lots, line.serials);
      if (problem !== null) {
        return { status: 'trace_problem', productName: line.order.description, problem: problem as TraceProblem };
      }
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'purchase_receipt.record_denied',
      entity: 'purchase_order',
      entityId: order.id,
      deniedDetail: `tried to receive ${formatFolio(order.folio)} of ${order.supplierName}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }

    const totalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
    const differences = differencesOf(lines, documentSubtotalCents, totalCents);
    const receiptId = uuidV7();
    const receivedAt = new Date().toISOString();
    const folio = this.#store.transaction(() => {
      const next = (this.#nextFolio.get(this.#tenantId) as unknown as { folio: number }).folio;
      this.#writeReceipt({ receiptId, folio: next, order, documentFolio, documentSubtotalCents, totalCents, lines, user, authorizedBy: approval.ownerId, receivedAt, differences });
      return next;
    });
    const updated = this.#sheetOf(order);
    return {
      status: 'recorded',
      receipt: updated.receipts.find(({ id }) => id === receiptId) ?? { id: receiptId, folio, documentFolio, receivedAt, lineCount: lines.length, totalCents },
      differences,
      state: updated.state,
    };
  }

  /** Writes the receipt, its lines, its movements, its audit entry and its operation; the caller holds the transaction. */
  #writeReceipt(receipt: {
    readonly receiptId: string;
    readonly folio: number;
    readonly order: PurchaseOrder;
    readonly documentFolio: string | null;
    readonly documentSubtotalCents: number | null;
    readonly totalCents: number;
    readonly lines: readonly PreparedReceiptLine[];
    readonly user: UserSummary;
    readonly authorizedBy: string;
    readonly receivedAt: string;
    readonly differences: readonly ReceiptDifference[];
  }): void {
    const { receiptId, folio, order, documentFolio, documentSubtotalCents, totalCents, lines, user, authorizedBy, receivedAt, differences } = receipt;
    this.#insertReceipt.run(receiptId, this.#tenantId, folio, order.id, order.supplierId, order.supplierName, documentFolio, documentSubtotalCents, totalCents, user.id, authorizedBy, receivedAt);
    for (const line of lines) {
      this.#insertLine.run(line.id, this.#tenantId, receiptId, line.order.lineNumber, line.order.productId, line.order.description, line.order.unit, line.quantityMilli, line.unitCostE6, line.lineTotalCents);
    }
    this.#stock.postWithinTransaction(
      lines.map((line) => ({
        productId: line.order.productId,
        type: 'purchase' as const,
        quantityMilli: line.quantityMilli,
        unitCostE6: line.unitCostE6,
        source: RECEIPT_LINE_SOURCE,
        sourceId: line.id,
      })),
    );
    const traces = new Map(lines.map((line) => [line.id, this.#trace.receiveWithinTransaction(line.id, line.order.productId, line.lots, line.serials, receivedAt)]));
    this.#audit.record({
      userId: user.id,
      action: 'purchase_receipt.record',
      entity: 'purchase_order',
      entityId: order.id,
      detail: `${formatReceiptFolio(folio)} of ${formatFolio(order.folio)} from ${order.supplierName}: ${lines.length} lines, ${totalCents} cents${documentFolio === null ? '' : `, document ${documentFolio}`}; ${describeDifferences(differences)}; approved by ${authorizedBy}`,
    });
    this.#outbox.enqueue(
      'purchase_receipt.recorded',
      {
        receiptId,
        folio,
        orderId: order.id,
        supplierId: order.supplierId,
        documentFolio,
        documentSubtotalCents,
        lines: lines.map((line) => ({
          lineId: line.id,
          orderLineNumber: line.order.lineNumber,
          productId: line.order.productId,
          description: line.order.description,
          unit: line.order.unit,
          quantityMilli: line.quantityMilli,
          unitCostE6: line.unitCostE6,
          lineTotalCents: line.lineTotalCents,
          // Only a line of a controlled product that arrived with its lots or serials carries them (ADR 0148).
          ...wireTrace(traces.get(line.id)!, this.#trace.flagsOf(line.order.productId).tracking),
        })),
        totalCents,
        receivedBy: user.id,
        authorizedBy,
        receivedAt,
      },
      receivedAt,
    );
    // After the receipt in the outbox, so the core knows the receipt before what it leaves owed.
    this.#payables.openWithinTransaction(receiptId, receivedAt);
  }

  /** What arrived of each line of a sent order, and the receipts of the order. */
  #sheetOf(order: PurchaseOrder): ReceivingSheet {
    const received = new Map(
      (this.#receivedByLine.all(this.#tenantId, order.id) as unknown as { order_line_number: number; received_milli: number }[]).map((row) => [row.order_line_number, row.received_milli]),
    );
    const lines: ReceivingLine[] = order.lines.map((line) => {
      const receivedMilli = received.get(line.lineNumber) ?? 0;
      return {
        lineNumber: line.lineNumber,
        productId: line.productId,
        description: line.description,
        supplierCode: line.supplierCode,
        unit: line.unit,
        orderedMilli: line.quantityMilli,
        receivedMilli,
        pendingMilli: Math.max(0, line.quantityMilli - receivedMilli),
        estimatedCostE6: line.unitCostE6,
        ...trackingOf(this.#trace.flagsOf(line.productId).tracking),
      };
    });
    const receipts = (
      this.#receiptsOf.all(this.#tenantId, order.id) as unknown as { id: string; folio: number; document_folio: string | null; received_at: string; total_cents: number; line_count: number }[]
    ).map(
      (row): ReceiptSummary => ({
        id: row.id,
        folio: row.folio,
        documentFolio: row.document_folio,
        receivedAt: row.received_at,
        lineCount: row.line_count,
        totalCents: row.total_cents,
      }),
    );
    return { orderId: order.id, orderFolio: order.folio, supplierId: order.supplierId, supplierName: order.supplierName, lines, receipts, state: receivedStateOf(lines) };
  }
}

/**
 * Checks the lines of a receipt against the order: each one names a line of the order once, with a quantity above zero in
 * the unit of the product and a cost in range.
 */
function prepareLines(sheet: ReceivingSheet, requested: readonly ReceiptLineRequest[]): PreparedReceiptLine[] {
  if (requested.length > MAX_ORDER_LINES) {
    throw new RangeError(`A receipt has at most ${MAX_ORDER_LINES} lines`);
  }
  const byNumber = new Map(sheet.lines.map((line) => [line.lineNumber, line]));
  const seen = new Set<number>();
  return requested.map((line) => {
    const order = byNumber.get(line.lineNumber);
    if (order === undefined) {
      throw new RangeError(`The order has no line ${line.lineNumber}`);
    }
    if (seen.has(line.lineNumber)) {
      throw new RangeError(`Line ${line.lineNumber} is received twice`);
    }
    seen.add(line.lineNumber);
    if (!Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0 || line.quantityMilli > MAX_ORDER_QUANTITY_MILLI) {
      throw new RangeError(`The quantity of ${order.description} must be a whole number of thousandths above zero and up to ${MAX_ORDER_QUANTITY_MILLI}`);
    }
    // Throws if the quantity is a fraction of a piece.
    quantityOf(line.quantityMilli, order.unit);
    if (!Number.isSafeInteger(line.unitCostE6) || line.unitCostE6 < 0 || line.unitCostE6 > MAX_ORDER_UNIT_COST_E6) {
      throw new RangeError(`The cost of ${order.description} must be a whole number of millionths from 0 up to ${MAX_ORDER_UNIT_COST_E6}`);
    }
    return {
      id: uuidV7(),
      order,
      quantityMilli: line.quantityMilli,
      unitCostE6: line.unitCostE6,
      lineTotalCents: orderLineCents(line.unitCostE6, line.quantityMilli),
      lots: line.lots ?? [],
      serials: line.serials ?? [],
    };
  });
}

function documentFolioOf(value: string | null): string | null {
  const folio = value?.trim() ?? '';
  if (folio.length > MAX_DOCUMENT_FOLIO_LENGTH) {
    throw new RangeError(`The folio of the document has at most ${MAX_DOCUMENT_FOLIO_LENGTH} characters`);
  }
  return folio === '' ? null : folio;
}

function documentSubtotalOf(value: number | null): number | null {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError('The subtotal of the document must be whole cents of zero or more');
  }
  return value;
}

/**
 * What did not match: lines that came short or over against what was still missing, costs that moved against the order,
 * and a document whose subtotal is not the sum of the lines.
 *
 * @param lines the lines of the receipt
 * @param documentSubtotalCents what the invoice or delivery note says before VAT, when it was typed
 * @param totalCents the sum of the lines
 * @returns the differences, in the order of the lines and the document last
 */
function differencesOf(lines: readonly PreparedReceiptLine[], documentSubtotalCents: number | null, totalCents: number): ReceiptDifference[] {
  const differences: ReceiptDifference[] = [];
  for (const { order, quantityMilli, unitCostE6 } of lines) {
    const base = { lineNumber: order.lineNumber, description: order.description };
    if (quantityMilli < order.pendingMilli) {
      differences.push({ kind: 'short', ...base, unit: order.unit, missingMilli: order.pendingMilli - quantityMilli });
    } else if (quantityMilli > order.pendingMilli) {
      differences.push({ kind: 'over', ...base, unit: order.unit, extraMilli: quantityMilli - order.pendingMilli });
    }
    if (order.estimatedCostE6 !== null && order.estimatedCostE6 > 0 && unitCostE6 !== order.estimatedCostE6) {
      differences.push({ kind: 'cost', ...base, estimatedCostE6: order.estimatedCostE6, unitCostE6, changeBasisPoints: costChangeBasisPoints(order.estimatedCostE6, unitCostE6) });
    }
  }
  if (documentSubtotalCents !== null && documentSubtotalCents !== totalCents) {
    differences.push({ kind: 'document', documentSubtotalCents, totalCents });
  }
  return differences;
}

/** The differences in a line of the audit log. */
function describeDifferences(differences: readonly ReceiptDifference[]): string {
  if (differences.length === 0) {
    return 'no differences';
  }
  return differences
    .map((difference) => {
      switch (difference.kind) {
        case 'short':
          return `line ${difference.lineNumber} short by ${difference.missingMilli} milli`;
        case 'over':
          return `line ${difference.lineNumber} over by ${difference.extraMilli} milli`;
        case 'cost':
          return `line ${difference.lineNumber} cost ${difference.estimatedCostE6} -> ${difference.unitCostE6} e6`;
        case 'document':
          return `document says ${difference.documentSubtotalCents} cents, received ${difference.totalCents}`;
      }
    })
    .join(', ');
}

/** The tracking a receiving line shows, absent for a plain product. */
function trackingOf(tracking: StockTracking): Pick<ReceivingLine, 'tracking'> {
  return tracking === 'none' ? {} : { tracking };
}
