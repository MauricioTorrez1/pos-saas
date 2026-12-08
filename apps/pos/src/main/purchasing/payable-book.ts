import type { StatementSync } from 'node:sqlite';

import { formatReceiptFolio } from '../../shared/purchase-receipt';
import { formatFolio } from '../../shared/supplier-order';
import {
  agingBucketOf,
  emptyBuckets,
  MAX_PAYMENT_REFERENCE_LENGTH,
  MAX_SUPPLIER_PAYMENT_CENTS,
  type AgingBucket,
  type Payable,
  type PayablesReport,
  type PaySupplierRequest,
  type PaySupplierResult,
  type StatementRow,
  type SupplierAging,
  type SupplierStatement,
} from '../../shared/supplier-payable';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { CashSessionStore } from '../cash/cash-session-store';
import type { LocalStore } from '../local-store/local-store';
import { localDayOf, parseDay } from '../reports/period';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

const MS_PER_DAY = 86_400_000;

/** A payable as SQLite gives it, with what was paid of it. */
interface PayableRow {
  readonly receipt_id: string;
  readonly receipt_folio: number;
  readonly order_folio: number;
  readonly document_folio: string | null;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly received_day: string;
  readonly due_day: string;
  readonly amount_cents: number;
  readonly paid_cents: number;
}

/** One movement of the account of a supplier, as SQLite gives it. */
interface MovementRow {
  readonly kind: 'receipt' | 'payment';
  readonly occurred_at: string;
  readonly receipt_folio: number;
  readonly order_folio: number;
  readonly document_folio: string | null;
  readonly method: 'cash' | 'transfer' | null;
  readonly reference: string | null;
  readonly amount_cents: number;
}

const PAYABLE_COLUMNS = `
  payable.receipt_id, receipt.folio AS receipt_folio, purchase_order.folio AS order_folio, receipt.document_folio,
  payable.supplier_id, supplier.name AS supplier_name, payable.received_day, payable.due_day, payable.amount_cents,
  (SELECT coalesce(sum(amount_cents), 0) FROM supplier_payment WHERE receipt_id = payable.receipt_id) AS paid_cents
  FROM supplier_payable AS payable
  JOIN purchase_receipt AS receipt ON receipt.id = payable.receipt_id
  JOIN purchase_order ON purchase_order.id = receipt.order_id
  JOIN supplier ON supplier.id = payable.supplier_id
`;

/**
 * The accounts payable to suppliers (F2-14, ADR 0094). Each receipt opens one payable for what the goods cost with VAT,
 * due the days of credit of the supplier after the goods arrived. A payment goes against one payable and never above its
 * balance. Cash leaves the drawer with a cash movement in the same transaction, so the cut of the day counts it; a transfer
 * does not touch the drawer. Balances are calculated from payables and payments, which are never edited or deleted.
 */
export class PayableBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #outbox: SyncOutbox;
  readonly #cash: Pick<CashSessionStore, 'findOpen' | 'writeMovement'>;
  readonly #now: () => Date;
  readonly #open: StatementSync;
  readonly #payableOf: StatementSync;
  readonly #openPayables: StatementSync;
  readonly #openPayablesOf: StatementSync;
  readonly #movementsOf: StatementSync;
  readonly #supplierTerms: StatementSync;
  readonly #insertPayment: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in, and who can approve with a PIN
   * @param audit the audit log
   * @param cash the cash sessions, for the payments in cash
   * @param now the clock, so a test can move time
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
    cash: Pick<CashSessionStore, 'findOpen' | 'writeMovement'>,
    now: () => Date = () => new Date(),
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#cash = cash;
    this.#now = now;
    // The VAT of each line is worked out on its amount before VAT, rounded half up to the cent, at the rate of its product.
    this.#open = store.prepare(`
      INSERT INTO supplier_payable (receipt_id, tenant_id, supplier_id, amount_cents, received_day, due_day, opened_at)
      SELECT receipt.id, receipt.tenant_id, receipt.supplier_id,
        (SELECT coalesce(sum((line.line_total_cents * (10000 + product.tax_rate_bp) * 2 + 10000) / 20000), 0)
         FROM purchase_receipt_line AS line JOIN product ON product.id = line.product_id WHERE line.receipt_id = receipt.id),
        ?3, date(?3, '+' || supplier.payment_terms_days || ' days'), receipt.received_at
      FROM purchase_receipt AS receipt JOIN supplier ON supplier.id = receipt.supplier_id
      WHERE receipt.tenant_id = ?1 AND receipt.id = ?2
      RETURNING amount_cents, due_day, supplier_id
    `);
    this.#payableOf = store.prepare(`SELECT ${PAYABLE_COLUMNS} WHERE payable.tenant_id = ? AND payable.receipt_id = ?`);
    this.#openPayables = store.prepare(`SELECT ${PAYABLE_COLUMNS} WHERE payable.tenant_id = ? AND paid_cents < payable.amount_cents ORDER BY payable.due_day, receipt.folio`);
    this.#openPayablesOf = store.prepare(
      `SELECT ${PAYABLE_COLUMNS} WHERE payable.tenant_id = ? AND payable.supplier_id = ? AND paid_cents < payable.amount_cents ORDER BY payable.due_day, receipt.folio`,
    );
    this.#movementsOf = store.prepare(`
      SELECT 'receipt' AS kind, payable.opened_at AS occurred_at, receipt.folio AS receipt_folio, purchase_order.folio AS order_folio,
        receipt.document_folio, NULL AS method, NULL AS reference, payable.amount_cents
      FROM supplier_payable AS payable
      JOIN purchase_receipt AS receipt ON receipt.id = payable.receipt_id
      JOIN purchase_order ON purchase_order.id = receipt.order_id
      WHERE payable.tenant_id = ?1 AND payable.supplier_id = ?2
      UNION ALL
      SELECT 'payment', payment.paid_at, receipt.folio, purchase_order.folio, receipt.document_folio, payment.method, payment.reference, payment.amount_cents
      FROM supplier_payment AS payment
      JOIN purchase_receipt AS receipt ON receipt.id = payment.receipt_id
      JOIN purchase_order ON purchase_order.id = receipt.order_id
      WHERE payment.tenant_id = ?1 AND payment.supplier_id = ?2
      ORDER BY occurred_at, kind DESC
    `);
    this.#supplierTerms = store.prepare('SELECT name, payment_terms_days FROM supplier WHERE tenant_id = ? AND id = ?');
    this.#insertPayment = store.prepare(`
      INSERT INTO supplier_payment (id, tenant_id, receipt_id, supplier_id, amount_cents, method, reference, cash_movement_id, paid_by, authorized_by, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  /**
   * Opens the payable of a receipt inside the transaction that records the receipt, and queues it for the core.
   *
   * @param receiptId the receipt just written
   * @param receivedAt when the goods arrived, in ISO 8601
   * @throws Error if no transaction is open, so a receipt never stands without what it owes
   */
  openWithinTransaction(receiptId: string, receivedAt: string): void {
    if (!this.#store.isInTransaction) {
      throw new Error('A payable is opened in the transaction of its receipt');
    }
    const receivedDay = localDayOf(Date.parse(receivedAt));
    const opened = this.#open.get(this.#tenantId, receiptId, receivedDay) as unknown as { amount_cents: number; due_day: string; supplier_id: string };
    this.#outbox.enqueue(
      'supplier_payable.opened',
      { receiptId, supplierId: opened.supplier_id, amountCents: opened.amount_cents, receivedDay, dueDay: opened.due_day },
      receivedAt,
    );
  }

  /**
   * The aging of what is owed: every supplier with a balance, split by the days past the due day.
   *
   * @returns the report as of today
   */
  report(): PayablesReport {
    const today = this.#today();
    const bySupplier = new Map<string, { name: string; buckets: Record<AgingBucket, number>; balance: number }>();
    const totals = emptyBuckets();
    let balanceCents = 0;
    for (const payable of (this.#openPayables.all(this.#tenantId) as unknown as PayableRow[]).map((row) => toPayable(row, today))) {
      const entry = bySupplier.get(payable.supplierId) ?? { name: payable.supplierName, buckets: emptyBuckets(), balance: 0 };
      entry.buckets[payable.bucket] += payable.balanceCents;
      entry.balance += payable.balanceCents;
      bySupplier.set(payable.supplierId, entry);
      totals[payable.bucket] += payable.balanceCents;
      balanceCents += payable.balanceCents;
    }
    const suppliers: SupplierAging[] = [...bySupplier.entries()]
      .map(([supplierId, { name, buckets, balance }]) => ({ supplierId, supplierName: name, buckets, balanceCents: balance }))
      .sort((a, b) => b.balanceCents - a.balanceCents || a.supplierName.localeCompare(b.supplierName, 'es'));
    return { asOfDay: today, suppliers, totals, balanceCents };
  }

  /**
   * The account of a supplier: what is still owed receipt by receipt, and every receipt and payment with its balance.
   *
   * @param supplierId the supplier
   * @returns the statement, or null if the business has no such supplier
   */
  statement(supplierId: string): SupplierStatement | null {
    const supplier = this.#supplierTerms.get(this.#tenantId, supplierId) as unknown as { name: string; payment_terms_days: number } | undefined;
    if (supplier === undefined) {
      return null;
    }
    const today = this.#today();
    let balance = 0;
    const rows: StatementRow[] = (this.#movementsOf.all(this.#tenantId, supplierId) as unknown as MovementRow[]).map((row) => {
      const isReceipt = row.kind === 'receipt';
      balance += isReceipt ? row.amount_cents : -row.amount_cents;
      return {
        kind: row.kind,
        occurredAt: row.occurred_at,
        description: isReceipt ? describeReceipt(row) : describePayment(row),
        chargeCents: isReceipt ? row.amount_cents : 0,
        paymentCents: isReceipt ? 0 : row.amount_cents,
        balanceCents: balance,
      };
    });
    return {
      supplierId,
      supplierName: supplier.name,
      paymentTermsDays: supplier.payment_terms_days,
      openPayables: (this.#openPayablesOf.all(this.#tenantId, supplierId) as unknown as PayableRow[]).map((row) => toPayable(row, today)),
      rows,
      balanceCents: balance,
    };
  }

  /**
   * Pays a supplier against one receipt. The owner pays, or a cashier with the PIN of an owner. A cash payment takes the
   * cash out of today's drawer in the same transaction, so the cut counts it; a transfer does not touch the drawer. The
   * payment, its audit entry and `supplier_payment.recorded` are written together.
   *
   * @param request the receipt, the amount, how it is paid and its reference
   * @returns the payable after the payment, or why nothing was paid
   * @throws Error if nobody is signed in
   * @throws RangeError if the amount or the reference break the rules
   */
  pay(request: PaySupplierRequest): PaySupplierResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Paying a supplier needs a person signed in');
    }
    if (!Number.isSafeInteger(request.amountCents) || request.amountCents < 1 || request.amountCents > MAX_SUPPLIER_PAYMENT_CENTS) {
      throw new RangeError(`A payment is whole cents from 1 up to ${MAX_SUPPLIER_PAYMENT_CENTS}`);
    }
    const reference = referenceOf(request.reference);
    const current = this.#find(request.receiptId);
    if (current === null) {
      return { status: 'not_found' };
    }
    if (request.amountCents > current.balanceCents) {
      return { status: 'over_balance', balanceCents: current.balanceCents };
    }
    const session = request.method === 'cash' ? this.#cash.findOpen() : null;
    if (request.method === 'cash' && session === null) {
      return { status: 'no_session' };
    }
    const label = `${formatReceiptFolio(current.receiptFolio)} de ${current.supplierName}`;
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'supplier_payment.record_denied',
      entity: 'purchase_receipt',
      entityId: current.receiptId,
      deniedDetail: `tried to pay ${request.amountCents} cents of ${label}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }

    const paymentId = uuidV7();
    const paidAt = this.#now().toISOString();
    this.#store.transaction(() => {
      const authorizedBy = approval.ownerId === user.id ? null : approval.ownerId;
      const cashMovementId = session === null ? null : this.#cash.writeMovement(session.id, 'out', request.amountCents, `Pago a proveedor: ${label}`, user.id, authorizedBy);
      this.#insertPayment.run(paymentId, this.#tenantId, current.receiptId, current.supplierId, request.amountCents, request.method, reference, cashMovementId, user.id, approval.ownerId, paidAt);
      this.#audit.record({
        userId: user.id,
        action: 'supplier_payment.record',
        entity: 'purchase_receipt',
        entityId: current.receiptId,
        detail: `${request.amountCents} cents of ${label} by ${request.method}${reference === null ? '' : ` (${reference})`}; ${current.balanceCents - request.amountCents} cents left; approved by ${approval.ownerId}`,
      });
      this.#outbox.enqueue(
        'supplier_payment.recorded',
        {
          paymentId,
          receiptId: current.receiptId,
          supplierId: current.supplierId,
          amountCents: request.amountCents,
          method: request.method,
          reference,
          cashMovementId,
          paidBy: user.id,
          authorizedBy: approval.ownerId,
          paidAt,
        },
        paidAt,
      );
    });
    return { status: 'paid', payable: this.#find(current.receiptId)! };
  }

  #find(receiptId: string): Payable | null {
    const row = this.#payableOf.get(this.#tenantId, receiptId) as unknown as PayableRow | undefined;
    return row === undefined ? null : toPayable(row, this.#today());
  }

  #today(): string {
    return localDayOf(this.#now().getTime());
  }
}

function toPayable(row: PayableRow, today: string): Payable {
  const daysOverdue = Math.round((parseDay(today) - parseDay(row.due_day)) / MS_PER_DAY);
  return {
    receiptId: row.receipt_id,
    receiptFolio: row.receipt_folio,
    orderFolio: row.order_folio,
    documentFolio: row.document_folio,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    receivedDay: row.received_day,
    dueDay: row.due_day,
    amountCents: row.amount_cents,
    paidCents: row.paid_cents,
    balanceCents: row.amount_cents - row.paid_cents,
    daysOverdue,
    bucket: agingBucketOf(daysOverdue),
  };
}

function describeReceipt(row: MovementRow): string {
  return [formatReceiptFolio(row.receipt_folio), formatFolio(row.order_folio), row.document_folio].filter((part) => part !== null).join(' · ');
}

function describePayment(row: MovementRow): string {
  const how = row.method === 'cash' ? 'Pago en efectivo' : 'Pago por transferencia';
  return `${how} de ${formatReceiptFolio(row.receipt_folio)}${row.reference === null ? '' : ` · ${row.reference}`}`;
}

function referenceOf(value: string | null): string | null {
  const reference = value?.trim() ?? '';
  if (reference.length > MAX_PAYMENT_REFERENCE_LENGTH) {
    throw new RangeError(`A reference has at most ${MAX_PAYMENT_REFERENCE_LENGTH} characters`);
  }
  return reference === '' ? null : reference;
}
