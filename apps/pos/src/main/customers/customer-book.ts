import type { StatementSync } from 'node:sqlite';

import {
  ERASED_CUSTOMER_NAME,
  PRIVACY_NOTICE_VERSION,
  cleanCustomer,
  customerSearchKey,
  normalizePhone,
  type Customer,
  type CustomerDraft,
  type CustomerFiscal,
  type CustomerHistoryEntry,
  type CustomerSummary,
  type EraseCustomerRequest,
  type EraseCustomerResult,
  type ReadCustomerRequest,
  type ReadCustomerResult,
  type SaveCustomerRequest,
  type SaveCustomerResult,
} from '../../shared/customers';
import type { CreditLimitRequest, CreditLimitResult } from '../../shared/accounts';
import type { UserSummary } from '../../shared/auth';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import type { CustomerState } from '../sync/pull-protocol';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The most customers a search lists: the counter needs a short list, not the whole book. */
export const MAX_SEARCH_RESULTS = 30;
/** The most entries the history of a customer shows at the register. The panel shows them all. */
export const MAX_HISTORY_ENTRIES = 100;

interface CustomerRow {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly rfc: string | null;
  readonly legal_name: string | null;
  readonly tax_regime: string | null;
  readonly postal_code: string | null;
  readonly cfdi_use: string | null;
  readonly notes: string | null;
  readonly is_active: number;
  readonly erased_at: string | null;
  readonly privacy_notice_version: number;
  readonly privacy_accepted_at: string;
  readonly privacy_recorded_by: string;
  readonly revision: number;
  readonly credit_limit_cents: number;
}

const COLUMNS = `id, name, phone, email, rfc, legal_name, tax_regime, postal_code, cfdi_use, notes, is_active, erased_at,
  privacy_notice_version, privacy_accepted_at, privacy_recorded_by, revision, credit_limit_cents`;

function toCustomer(row: CustomerRow): Customer {
  const fiscal: CustomerFiscal | null =
    row.rfc === null
      ? null
      : { rfc: row.rfc, legalName: row.legal_name!, taxRegime: row.tax_regime!, postalCode: row.postal_code!, cfdiUse: row.cfdi_use! };
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    fiscal,
    notes: row.notes,
    isActive: row.is_active === 1,
    erased: row.erased_at !== null,
    privacyNoticeVersion: row.privacy_notice_version,
    privacyAcceptedAt: row.privacy_accepted_at,
    revision: row.revision,
    creditLimitCents: row.credit_limit_cents,
  };
}

function toSummary(row: CustomerRow): CustomerSummary {
  return { id: row.id, name: row.name, phone: row.phone, isActive: row.is_active === 1, hasFiscal: row.rfc !== null };
}

/** The names of the fields that differ, never their values: they are personal data (LFPDPPP). */
function changedFields(before: Customer, after: CustomerDraft): string[] {
  const changed: string[] = [];
  if (before.name !== after.name) changed.push('name');
  if (before.phone !== after.phone) changed.push('phone');
  if (before.email !== after.email) changed.push('email');
  if (JSON.stringify(before.fiscal) !== JSON.stringify(after.fiscal)) changed.push('fiscal');
  if (before.notes !== after.notes) changed.push('notes');
  if (before.isActive !== after.isActive) changed.push(after.isActive ? 'reactivated' : 'given_up');
  return changed;
}

function presentFields(customer: CustomerDraft): string[] {
  const present = ['name'];
  if (customer.phone !== null) present.push('phone');
  if (customer.email !== null) present.push('email');
  if (customer.fiscal !== null) present.push('fiscal');
  if (customer.notes !== null) present.push('notes');
  return present;
}

/**
 * The customers of the business at this register (F2-04, F2-05, ADR 0092). Anyone signed in searches and adds a customer,
 * once the customer accepted the privacy notice; reading the whole customer, changing it and erasing it needs the owner,
 * or the PIN of an owner for a cashier. Every write goes with its audit entry (field names only, never values) and with
 * its `customer.upserted` operation for the core in one transaction. The copy with the highest revision wins.
 */
export class CustomerBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #outbox: SyncOutbox;
  readonly #byId: StatementSync;
  readonly #search: StatementSync;
  readonly #searchAny: StatementSync;
  readonly #insert: StatementSync;
  readonly #update: StatementSync;
  readonly #erase: StatementSync;
  readonly #upsertFromCore: StatementSync;
  readonly #history: StatementSync;
  readonly #setLimit: StatementSync;
  readonly #limitFromCore: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in, and who can approve with a PIN
   * @param audit the audit log
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#byId = store.prepare(`SELECT ${COLUMNS} FROM customer WHERE tenant_id = ? AND id = ?`);
    const search = `SELECT ${COLUMNS} FROM customer
      WHERE tenant_id = ? AND (search_text LIKE '%' || ? || '%' ESCAPE '\\' OR (? <> '' AND phone LIKE ? || '%'))`;
    this.#search = store.prepare(`${search} AND is_active = 1 ORDER BY search_text, id LIMIT ${MAX_SEARCH_RESULTS}`);
    this.#searchAny = store.prepare(`${search} ORDER BY search_text, id LIMIT ${MAX_SEARCH_RESULTS}`);
    this.#insert = store.prepare(`
      INSERT INTO customer (id, tenant_id, name, search_text, phone, email, rfc, legal_name, tax_regime, postal_code, cfdi_use, notes,
        is_active, privacy_notice_version, privacy_accepted_at, privacy_recorded_by, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    this.#update = store.prepare(`
      UPDATE customer SET name = ?, search_text = ?, phone = ?, email = ?, rfc = ?, legal_name = ?, tax_regime = ?, postal_code = ?,
        cfdi_use = ?, notes = ?, is_active = ?, revision = revision + 1, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND revision = ?
    `);
    this.#erase = store.prepare(`
      UPDATE customer SET name = ?, search_text = ?, phone = NULL, email = NULL, rfc = NULL, legal_name = NULL, tax_regime = NULL,
        postal_code = NULL, cfdi_use = NULL, notes = NULL, is_active = 0, erased_at = ?, revision = revision + 1, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND revision = ?
    `);
    // The core's copy replaces the local one when its revision is the same or higher; on a tie the core wins.
    this.#upsertFromCore = store.prepare(`
      INSERT INTO customer (id, tenant_id, name, search_text, phone, email, rfc, legal_name, tax_regime, postal_code, cfdi_use, notes,
        is_active, erased_at, privacy_notice_version, privacy_accepted_at, privacy_recorded_by, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'core', ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, search_text = excluded.search_text, phone = excluded.phone,
        email = excluded.email, rfc = excluded.rfc, legal_name = excluded.legal_name, tax_regime = excluded.tax_regime,
        postal_code = excluded.postal_code, cfdi_use = excluded.cfdi_use, notes = excluded.notes, is_active = excluded.is_active,
        erased_at = coalesce(customer.erased_at, excluded.erased_at), revision = excluded.revision, updated_at = excluded.updated_at
      WHERE customer.tenant_id = excluded.tenant_id AND excluded.revision >= customer.revision
        AND (customer.erased_at IS NULL OR excluded.erased_at IS NOT NULL)
    `);
    this.#setLimit = store.prepare(`
      UPDATE customer SET credit_limit_cents = ?, revision = revision + 1, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND revision = ? AND erased_at IS NULL
    `);
    // The limit follows the core's copy only when that copy won, so an older copy never lowers or raises it.
    this.#limitFromCore = store.prepare('UPDATE customer SET credit_limit_cents = ? WHERE tenant_id = ? AND id = ? AND revision = ?');
    this.#history = store.prepare(`
      SELECT kind, id, folio, at, total_cents FROM (
        SELECT 'sale' AS kind, id, folio, resolved_at AS at, total_cents FROM sale
          WHERE tenant_id = ?1 AND customer_id = ?2 AND status = 'completed'
        UNION ALL
        SELECT 'return', sale_return.id, sale.folio, sale_return.occurred_at, sale_return.total_cents
          FROM sale_return JOIN sale ON sale.id = sale_return.sale_id
          WHERE sale_return.tenant_id = ?1 AND sale.customer_id = ?2
        UNION ALL
        SELECT 'quote', quote.id, quote.folio, quote.created_at,
          (SELECT coalesce(sum(total_cents), 0) FROM quote_line WHERE quote_line.quote_id = quote.id)
          FROM quote WHERE quote.tenant_id = ?1 AND quote.customer_id = ?2
      ) ORDER BY at DESC, id DESC LIMIT ${MAX_HISTORY_ENTRIES}
    `);
  }

  /**
   * Searches by name (any case, any accent) or by the first digits of the phone, by name.
   *
   * @param query what was typed; empty lists the first customers by name
   * @param includeInactive whether the given-up and erased customers are listed too
   * @returns at most {@link MAX_SEARCH_RESULTS} customers, without e-mail nor fiscal data
   */
  search(query: string, includeInactive: boolean): CustomerSummary[] {
    const key = customerSearchKey(query).replace(/[\\%_]/gu, (char) => `\\${char}`);
    const digits = normalizePhone(query) ?? '';
    const phonePrefix = /^\+?[0-9]{3,15}$/u.test(digits) ? digits : '';
    const statement = includeInactive ? this.#searchAny : this.#search;
    const rows = statement.all(this.#tenantId, key, phonePrefix, phonePrefix) as unknown as CustomerRow[];
    return rows.map(toSummary);
  }

  /**
   * Reads what the counter needs of one customer, for a sale or a quote that names it.
   *
   * @param customerId the customer
   * @returns the summary, or null if the business has none with that id
   */
  summary(customerId: string): CustomerSummary | null {
    const row = this.#row(customerId);
    return row === undefined ? null : toSummary(row);
  }

  /**
   * Reads a whole customer with what it did at this register. A cashier needs the PIN of an owner, because the e-mail and
   * the fiscal data are personal data.
   *
   * @param request the customer and the PIN when a cashier asks
   * @returns the customer and its history, or why it was not shown
   * @throws Error if nobody is signed in
   */
  read(request: ReadCustomerRequest): ReadCustomerResult {
    const user = this.#requireUser('Reading a customer');
    const row = this.#row(request.customerId);
    if (row === undefined) {
      return { status: 'not_found' };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'customer.read_denied',
      entity: 'customer',
      entityId: request.customerId,
      deniedDetail: 'tried to read the personal data of a customer',
    });
    if (isRefusal(approval)) {
      return approval;
    }
    return { status: 'found', customer: toCustomer(row), history: this.history(request.customerId) };
  }

  /**
   * Lists what a customer did at this register, newest first: purchases, returns and quotes (F2-05). The invoices live in
   * the core and show in the panel.
   *
   * @param customerId the customer
   * @returns at most {@link MAX_HISTORY_ENTRIES} entries
   */
  history(customerId: string): CustomerHistoryEntry[] {
    const rows = this.#history.all(this.#tenantId, customerId) as unknown as {
      kind: CustomerHistoryEntry['kind'];
      id: string;
      folio: number;
      at: string;
      total_cents: number;
    }[];
    return rows.map((row) => ({ kind: row.kind, id: row.id, folio: row.folio, at: row.at, totalCents: row.total_cents }));
  }

  /**
   * Adds a customer, or changes one. Adding needs the accepted privacy notice and nothing else: a cashier adds one at the
   * counter. Changing needs the revision the screen saw, and the owner or the PIN of an owner.
   *
   * @param request what the form collected
   * @returns `saved` with the customer, or why nothing was written
   * @throws Error if nobody is signed in
   */
  save(request: SaveCustomerRequest): SaveCustomerResult {
    const user = this.#requireUser('Saving a customer');
    const { draft, errors } = cleanCustomer(request);
    if (errors.length > 0) {
      return { status: 'invalid', errors };
    }
    if (request.customerId === undefined) {
      if (request.privacyAccepted !== true) {
        return { status: 'privacy_required' };
      }
      return { status: 'saved', customer: this.#create(user.id, draft) };
    }
    const row = this.#row(request.customerId);
    if (row === undefined) {
      return { status: 'not_found' };
    }
    const current = toCustomer(row);
    if (current.erased) {
      return { status: 'erased' };
    }
    if (current.revision !== request.expectedRevision) {
      return { status: 'stale', customer: current };
    }
    const changed = changedFields(current, draft);
    if (changed.length === 0) {
      return { status: 'unchanged', customer: current };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'customer.save_denied',
      entity: 'customer',
      entityId: current.id,
      deniedDetail: `tried to change the fields ${changed.join(', ')} of a customer`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const now = new Date().toISOString();
    this.#store.transaction(() => {
      const fiscal = draft.fiscal;
      const written = this.#update.run(
        draft.name,
        customerSearchKey(draft.name),
        draft.phone,
        draft.email,
        fiscal?.rfc ?? null,
        fiscal?.legalName ?? null,
        fiscal?.taxRegime ?? null,
        fiscal?.postalCode ?? null,
        fiscal?.cfdiUse ?? null,
        draft.notes,
        draft.isActive ? 1 : 0,
        now,
        this.#tenantId,
        current.id,
        current.revision,
      );
      if (Number(written.changes) !== 1) {
        throw new Error('The customer changed while it was being saved');
      }
      this.#audit.record({
        userId: user.id,
        action: 'customer.update',
        entity: 'customer',
        entityId: current.id,
        detail: `changed ${changed.join(', ')}; revision ${current.revision + 1}; approved by ${approval.ownerId}`,
      });
      this.#queue(current.id, user.id, approval.ownerId, now);
    });
    return { status: 'saved', customer: toCustomer(this.#row(current.id)!) };
  }

  /**
   * Erases the personal data of a customer who asked for it (LFPDPPP, cancellation right). The name becomes a placeholder
   * and the sales keep pointing at the id. It cannot be undone.
   *
   * @param request the customer, the revision the screen saw, and the PIN when a cashier asks
   * @returns `erased` with what is left, or why nothing was written
   * @throws Error if nobody is signed in
   */
  erase(request: EraseCustomerRequest): EraseCustomerResult {
    const user = this.#requireUser('Erasing a customer');
    const row = this.#row(request.customerId);
    if (row === undefined) {
      return { status: 'not_found' };
    }
    const current = toCustomer(row);
    if (current.erased) {
      return { status: 'already_erased' };
    }
    if (current.revision !== request.expectedRevision) {
      return { status: 'stale', customer: current };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'customer.erase_denied',
      entity: 'customer',
      entityId: current.id,
      deniedDetail: 'tried to erase a customer',
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const now = new Date().toISOString();
    this.#store.transaction(() => {
      const written = this.#erase.run(
        ERASED_CUSTOMER_NAME,
        customerSearchKey(ERASED_CUSTOMER_NAME),
        now,
        now,
        this.#tenantId,
        current.id,
        current.revision,
      );
      if (Number(written.changes) !== 1) {
        throw new Error('The customer changed while it was being erased');
      }
      this.#audit.record({
        userId: user.id,
        action: 'customer.erase',
        entity: 'customer',
        entityId: current.id,
        detail: `erased ${presentFields(current).join(', ')}; approved by ${approval.ownerId}`,
      });
      this.#queue(current.id, user.id, approval.ownerId, now);
    });
    return { status: 'erased', customer: toCustomer(this.#row(current.id)!) };
  }

  /**
   * Writes the copy of a customer that came from the core, inside the transaction of the pull page. It replaces the local
   * copy when its revision is the same or higher, and an erased customer is never brought back.
   *
   * @param customerId the customer
   * @param state the state the core sent
   * @returns true if the local copy changed
   */
  applyFromCore(customerId: string, state: CustomerState): boolean {
    const fiscal = state.fiscal;
    const now = new Date().toISOString();
    const written = this.#upsertFromCore.run(
      customerId,
      this.#tenantId,
      state.name,
      customerSearchKey(state.name),
      state.phone,
      state.email,
      fiscal?.rfc ?? null,
      fiscal?.legalName ?? null,
      fiscal?.taxRegime ?? null,
      fiscal?.postalCode ?? null,
      fiscal?.cfdiUse ?? null,
      state.notes,
      state.isActive && !state.erased ? 1 : 0,
      state.erased ? now : null,
      state.privacyNoticeVersion,
      state.privacyAcceptedAt,
      state.revision,
      now,
      now,
    );
    const changed = Number(written.changes) === 1;
    if (changed && state.creditLimitCents !== undefined) {
      this.#limitFromCore.run(state.creditLimitCents, this.#tenantId, customerId, state.revision);
    }
    return changed;
  }

  /**
   * Sets what a customer may owe on credit (F2-09, ADR 0097). Only an owner does: the one signed in, or a cashier with the
   * PIN of an owner. The change raises the revision and travels to the core with the customer.
   *
   * @param request the customer, the new limit in cents (0 takes the credit away), the revision read, and the PIN
   * @returns `saved` with the new revision, or why not
   * @throws Error if nobody is signed in
   */
  setCreditLimit(request: CreditLimitRequest): CreditLimitResult {
    const user = this.#requireUser('Setting a credit limit');
    if (!Number.isSafeInteger(request.creditLimitCents) || request.creditLimitCents < 0) {
      return { status: 'invalid', message: 'El límite de crédito es una cantidad de cero o más pesos.' };
    }
    const row = this.#row(request.customerId);
    if (row === undefined || row.erased_at !== null) {
      return { status: 'not_found' };
    }
    if (row.revision !== request.expectedRevision) {
      return { status: 'stale' };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'customer.credit_limit_denied',
      entity: 'customer',
      entityId: row.id,
      deniedDetail: 'tried to change the credit limit of a customer',
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const now = new Date().toISOString();
    this.#store.transaction(() => {
      if (Number(this.#setLimit.run(request.creditLimitCents, now, this.#tenantId, row.id, row.revision).changes) !== 1) {
        throw new Error('The customer changed while its credit limit was being saved');
      }
      this.#audit.record({
        userId: user.id,
        action: 'customer.credit_limit_changed',
        entity: 'customer',
        entityId: row.id,
        detail: `from ${row.credit_limit_cents} to ${request.creditLimitCents} cents; approved by ${approval.ownerId}`,
      });
      this.#queue(row.id, user.id, approval.ownerId, now);
    });
    return { status: 'saved', revision: row.revision + 1 };
  }

  #create(userId: string, draft: CustomerDraft): Customer {
    const customerId = uuidV7();
    const now = new Date().toISOString();
    const fiscal = draft.fiscal;
    this.#store.transaction(() => {
      this.#insert.run(
        customerId,
        this.#tenantId,
        draft.name,
        customerSearchKey(draft.name),
        draft.phone,
        draft.email,
        fiscal?.rfc ?? null,
        fiscal?.legalName ?? null,
        fiscal?.taxRegime ?? null,
        fiscal?.postalCode ?? null,
        fiscal?.cfdiUse ?? null,
        draft.notes,
        draft.isActive ? 1 : 0,
        PRIVACY_NOTICE_VERSION,
        now,
        userId,
        now,
        now,
      );
      this.#audit.record({
        userId,
        action: 'customer.create',
        entity: 'customer',
        entityId: customerId,
        detail: `with ${presentFields(draft).join(', ')}; privacy notice ${PRIVACY_NOTICE_VERSION} accepted`,
      });
      this.#queue(customerId, userId, null, now);
    });
    return toCustomer(this.#row(customerId)!);
  }

  /** Sends the whole state of the customer to the core, in the transaction that changed it. */
  #queue(customerId: string, savedBy: string, authorizedBy: string | null, now: string): void {
    const row = this.#row(customerId)!;
    const customer = toCustomer(row);
    this.#outbox.enqueue(
      'customer.upserted',
      {
        customerId,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        fiscal: customer.fiscal,
        notes: customer.notes,
        isActive: customer.isActive,
        erased: customer.erased,
        privacy: {
          noticeVersion: customer.privacyNoticeVersion,
          acceptedAt: customer.privacyAcceptedAt,
          // A customer that came from the panel does not say who recorded the notice; the core keeps its own record of it.
          recordedBy: UUID_V7.test(row.privacy_recorded_by) ? row.privacy_recorded_by : savedBy,
        },
        revision: customer.revision,
        creditLimitCents: customer.creditLimitCents,
        savedBy,
        authorizedBy,
      },
      now,
    );
  }

  #row(customerId: string): CustomerRow | undefined {
    return this.#byId.get(this.#tenantId, customerId) as unknown as CustomerRow | undefined;
  }

  #requireUser(what: string): UserSummary {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error(`${what} needs a person signed in`);
    }
    return user;
  }
}
