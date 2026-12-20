import type { StatementSync } from 'node:sqlite';

import {
  agingBuckets,
  balanceOf,
  COLLECTED_METHODS,
  creditDecision,
  MAX_ACCOUNT_REFERENCE,
  SYNC_FRESH_MS,
  type AccountEntry,
  type AccountPaymentRequest,
  type AccountPaymentResult,
  type AccountStatement,
  type AccountSummary,
  type AgingBuckets,
  type AgingReport,
  type AgingRow,
  type CollectedMethod,
  type CreditRefusal,
} from '../../shared/accounts';
import type { UserSummary } from '../../shared/auth';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

/** The shortest card number; a folio with this many digits in a row may be a card number, which is never kept. */
const CARD_NUMBER_DIGITS = 13;

interface EntryRow {
  readonly id: string;
  readonly kind: AccountEntry['kind'];
  readonly amount_cents: number;
  readonly occurred_at: string;
  readonly folio: number | null;
  readonly method: CollectedMethod | null;
  readonly reference: string | null;
}

interface CustomerCreditRow {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly credit_limit_cents: number;
  readonly erased_at: string | null;
  readonly revision: number;
}

/** What the account book needs besides the database. */
export interface AccountBookDependencies {
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
  /** The open cash session of the day, where a payment on account is counted; null when the cash is closed. */
  readonly openSessionId: () => string | null;
  /**
   * Whether this register talks to a core; without one the local ledger is the whole ledger. A function is asked each
   * time, because the owner can connect the register while it runs (E1-82).
   */
  readonly coreConfigured: boolean | (() => boolean);
  readonly now?: () => Date;
  /** What a payment on account does outside the account, such as the points it earns (F2-06); runs in its transaction. */
  readonly onPayment?: (customerId: string, paymentId: string, amountCents: number, occurredAt: string) => void;
}

/** A sale about to be completed with a part on credit. */
export interface CreditCheck {
  readonly customerId: string | null;
  readonly amountCents: number;
  readonly saleId: string;
  readonly ownerPin?: string;
}

/**
 * The accounts of customers at this register (F2-09, F2-10, ADR 0097). The balance is never stored: it is the sum of the
 * append-only ledger `account_entry`, where sales on credit and refunds write themselves through triggers and payments on
 * account are written here with their operation for the core, in one transaction.
 */
export class AccountBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: AccountBookDependencies;
  readonly #outbox: SyncOutbox;
  readonly #customer: StatementSync;
  readonly #entries: StatementSync;
  readonly #owing: StatementSync;
  readonly #insertPayment: StatementSync;
  readonly #lastPull: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps the audit log, the owner gate, the cash session and whether a core is configured
   */
  constructor(store: LocalStore, tenantId: string, deps: AccountBookDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#customer = store.prepare('SELECT id, name, phone, credit_limit_cents, erased_at, revision FROM customer WHERE tenant_id = ? AND id = ?');
    this.#entries = store.prepare(`
      SELECT e.id, e.kind, e.amount_cents, e.occurred_at, s.folio, e.method, e.reference
      FROM account_entry e LEFT JOIN sale s ON s.id = e.sale_id
      WHERE e.tenant_id = ? AND e.customer_id = ? ORDER BY e.occurred_at, e.id
    `);
    this.#owing = store.prepare(`
      SELECT c.id, c.name, c.phone, c.credit_limit_cents, c.erased_at, c.revision FROM customer c
      WHERE c.tenant_id = ? AND EXISTS (SELECT 1 FROM account_entry e WHERE e.tenant_id = c.tenant_id AND e.customer_id = c.id)
      ORDER BY c.name, c.id
    `);
    this.#insertPayment = store.prepare(`
      INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, method, reference, cash_session_id, recorded_by)
      VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?)
    `);
    this.#lastPull = store.prepare('SELECT updated_at FROM sync_pull_state WHERE tenant_id = ?');
  }

  /**
   * Reads the credit of a customer.
   *
   * @param customerId the customer
   * @returns the limit, the balance, what is still available and the aging, or null if the customer does not exist
   */
  summary(customerId: string): AccountSummary | null {
    const customer = this.#customerRow(customerId);
    return customer === undefined ? null : this.#summarize(customer, this.#entryRows(customerId));
  }

  /**
   * Reads every movement of a customer with the running balance, oldest first.
   *
   * @param customerId the customer
   * @returns the statement, or null if the customer does not exist
   */
  statement(customerId: string): AccountStatement | null {
    const customer = this.#customerRow(customerId);
    if (customer === undefined) {
      return null;
    }
    const rows = this.#entryRows(customerId);
    let running = 0;
    const lines = rows.map((row) => {
      running += row.kind === 'charge' ? row.amount_cents : -row.amount_cents;
      return { ...toEntry(row), balanceCents: running };
    });
    return { ...this.#summarize(customer, rows), lines };
  }

  /**
   * Sorts what every customer owes by age (F2-10): 0–30, 31–60, 61–90 and more than 90 days.
   *
   * @returns the customers who owe something, the largest balance first, with the totals
   */
  aging(): AgingReport {
    const asOf = this.#today();
    const rows: AgingRow[] = [];
    for (const customer of this.#owing.all(this.#tenantId) as unknown as CustomerCreditRow[]) {
      const entries = this.#entryRows(customer.id);
      const balanceCents = balanceOf(entries.map(toEntry));
      if (balanceCents <= 0) {
        continue;
      }
      rows.push({
        customerId: customer.id,
        name: customer.name,
        phone: customer.phone,
        creditLimitCents: customer.credit_limit_cents,
        balanceCents,
        buckets: agingBuckets(entries.map(toEntry), asOf),
        overLimit: balanceCents > customer.credit_limit_cents,
      });
    }
    rows.sort((a, b) => b.balanceCents - a.balanceCents || a.name.localeCompare(b.name));
    const totals = rows.reduce<AgingBuckets>(
      (sum, { buckets }) => ({
        upTo30Cents: sum.upTo30Cents + buckets.upTo30Cents,
        upTo60Cents: sum.upTo60Cents + buckets.upTo60Cents,
        upTo90Cents: sum.upTo90Cents + buckets.upTo90Cents,
        over90Cents: sum.over90Cents + buckets.over90Cents,
      }),
      { upTo30Cents: 0, upTo60Cents: 0, upTo90Cents: 0, over90Cents: 0 },
    );
    return { asOf, rows, totals };
  }

  /**
   * Records a payment on account (F2-10). It counts in the cut of the open cash session, by its way of payment. A payment
   * never passes the balance: there is no credit in favor of a customer.
   *
   * @param request the customer, the amount, the way of payment and its reference
   * @param user who collected it
   * @returns `recorded` with the new balance, or why not
   */
  recordPayment(request: AccountPaymentRequest, user: UserSummary): AccountPaymentResult {
    const customer = this.#customerRow(request.customerId);
    if (customer === undefined) {
      return { status: 'not_found' };
    }
    const problem = paymentProblem(request);
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const sessionId = this.#deps.openSessionId();
    if (sessionId === null) {
      return { status: 'cash_closed' };
    }
    const paymentId = uuidV7();
    const reference = request.method === 'cash' ? null : request.reference!.trim();
    const now = this.#now().toISOString();
    const result = this.#store.transaction((): AccountPaymentResult => {
      // Read inside the transaction, so two payments cannot both pass the balance.
      const balanceCents = balanceOf(this.#entryRows(customer.id).map(toEntry));
      if (request.amountCents > balanceCents) {
        return { status: 'invalid', message: `El cliente debe ${pesos(Math.max(balanceCents, 0))}; el abono no puede pasar el saldo.` };
      }
      this.#insertPayment.run(paymentId, this.#tenantId, customer.id, request.amountCents, now, request.method, reference, sessionId, user.id);
      this.#outbox.enqueue(
        'account_payment.recorded',
        {
          paymentId,
          customerId: customer.id,
          cashSessionId: sessionId,
          method: request.method,
          amountCents: request.amountCents,
          reference,
          recordedBy: user.id,
          recordedAt: now,
        },
        now,
      );
      this.#deps.audit.record({
        userId: user.id,
        action: 'account.payment_recorded',
        entity: 'customer',
        entityId: customer.id,
        detail: `${request.amountCents} cents by ${request.method}; balance ${balanceCents - request.amountCents} cents`,
      });
      this.#deps.onPayment?.(customer.id, paymentId, request.amountCents, now);
      return { status: 'recorded', paymentId, balanceCents: balanceCents - request.amountCents };
    });
    return result;
  }

  /**
   * Decides whether a sale can leave part of its total on credit (F2-09, ADR 0097). It is called inside the transaction
   * that completes the sale, right before the payment and its charge are written, so two sales of this register cannot
   * pass the limit together. A sale over the limit, or one while the balance may miss other registers, needs the owner.
   *
   * @param check the customer, what the sale leaves on credit, the sale and the PIN of an owner if one was typed
   * @param user who sells
   * @returns null when the sale may go on, or why it cannot
   */
  checkCredit(check: CreditCheck, user: UserSummary): CreditRefusal | null {
    if (check.customerId === null) {
      return { status: 'credit_refused', reason: 'no_customer' };
    }
    const customer = this.#customerRow(check.customerId);
    if (customer === undefined || customer.erased_at !== null) {
      return { status: 'credit_refused', reason: customer === undefined ? 'no_customer' : 'erased' };
    }
    const balanceCents = balanceOf(this.#entryRows(customer.id).map(toEntry));
    const decision = creditDecision({
      balanceCents,
      creditLimitCents: customer.credit_limit_cents,
      amountCents: check.amountCents,
      balanceIsCurrent: this.isBalanceCurrent(),
    });
    if (decision === 'allowed') {
      return null;
    }
    const detail = decision === 'over_limit' ? 'tried to sell over the credit limit' : 'tried to sell on credit with an old balance';
    const approval = this.#deps.gate.authorize({
      user,
      ownerPin: check.ownerPin,
      deniedAction: 'credit.override_denied',
      entity: 'customer',
      entityId: customer.id,
      deniedDetail: detail,
    });
    if (isRefusal(approval)) {
      return {
        status: 'credit_needs_owner',
        reason: decision,
        balanceCents,
        creditLimitCents: customer.credit_limit_cents,
        ownerRefusal: approval.status === 'authorization_required' && check.ownerPin === undefined ? null : approval.status,
      };
    }
    this.#deps.audit.record({
      userId: user.id,
      action: decision === 'over_limit' ? 'credit.over_limit' : 'credit.stale_balance',
      entity: 'customer',
      entityId: customer.id,
      detail: `sale ${check.saleId}: ${check.amountCents} cents on credit with ${balanceCents} owed and a limit of ${customer.credit_limit_cents}; approved by ${approval.ownerId}`,
    });
    return null;
  }

  /**
   * Says whether the local ledger can be trusted as the whole balance (ADR 0097): always without a core, and with one only
   * while the last download is recent.
   *
   * @returns true when no other register may have sold on credit unseen
   */
  isBalanceCurrent(): boolean {
    const { coreConfigured } = this.#deps;
    if (!(typeof coreConfigured === 'function' ? coreConfigured() : coreConfigured)) {
      return true;
    }
    const row = this.#lastPull.get(this.#tenantId) as { updated_at: string } | undefined;
    return row !== undefined && this.#now().getTime() - Date.parse(row.updated_at) <= SYNC_FRESH_MS;
  }

  #summarize(customer: CustomerCreditRow, rows: readonly EntryRow[]): AccountSummary {
    const entries = rows.map(toEntry);
    const balanceCents = balanceOf(entries);
    return {
      customerId: customer.id,
      name: customer.name,
      revision: customer.revision,
      creditLimitCents: customer.credit_limit_cents,
      balanceCents,
      availableCents: Math.max(customer.credit_limit_cents - balanceCents, 0),
      buckets: agingBuckets(entries, this.#today()),
    };
  }

  #customerRow(customerId: string): CustomerCreditRow | undefined {
    return this.#customer.get(this.#tenantId, customerId) as unknown as CustomerCreditRow | undefined;
  }

  #entryRows(customerId: string): EntryRow[] {
    return this.#entries.all(this.#tenantId, customerId) as unknown as EntryRow[];
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  /** Today on the calendar of the store, which runs on the local clock of the register. */
  #today(): string {
    const now = this.#now();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
  }
}

function toEntry(row: EntryRow): AccountEntry {
  return {
    id: row.id,
    kind: row.kind,
    amountCents: row.amount_cents,
    occurredAt: row.occurred_at,
    saleFolio: row.folio,
    method: row.method,
    reference: row.reference,
  };
}

/**
 * Checks a payment on account before anything is read from the database.
 *
 * @param request what the screen sent
 * @returns the message to show, or null when it is fine
 */
export function paymentProblem(request: AccountPaymentRequest): string | null {
  if (!Number.isSafeInteger(request.amountCents) || request.amountCents <= 0) {
    return 'Escribe cuánto abona el cliente.';
  }
  if (!(COLLECTED_METHODS as readonly string[]).includes(request.method)) {
    return 'Elige cómo paga el cliente.';
  }
  if (request.method === 'cash') {
    return null;
  }
  const reference = request.reference?.trim() ?? '';
  if (reference === '' || reference.length > MAX_ACCOUNT_REFERENCE) {
    return request.method === 'transfer' ? 'Escribe la referencia de la transferencia.' : 'Escribe el folio de la terminal.';
  }
  if (request.method === 'card_manual' && new RegExp(`\\d{${CARD_NUMBER_DIGITS},}`).test(reference.replace(/[\s-]/gu, ''))) {
    return 'Eso parece un número de tarjeta. Escribe solo el folio de la terminal.';
  }
  return null;
}

function pesos(cents: number): string {
  return `$${(cents / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
