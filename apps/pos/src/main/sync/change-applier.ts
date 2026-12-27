import type { StatementSync } from 'node:sqlite';

import type { CustomerBook } from '../customers/customer-book';
import { CompositionWriter } from '../local-store/composition-writer';
import type { LocalStore } from '../local-store/local-store';
import { INITIAL_CURSOR, isCursorBehind, type PullChange, type PullPage, type SupplierPullState } from './pull-protocol';
import { SyncProtocolError } from './sync-protocol';

/** What applying one page changed. */
export interface ApplyOutcome {
  /** Products created or replaced with the state of the core. */
  readonly productsSaved: number;
  /** Products removed because the core deleted them. */
  readonly productsRemoved: number;
  /** Staff members created or replaced. */
  readonly staffSaved: number;
  /** Review decisions saved or replaced. */
  readonly reviewsSaved: number;
  /** Suppliers created or replaced because the core had a newer revision (F2-11). */
  readonly suppliersSaved: number;
  /** Customers created or replaced with the copy of the core (F2-04). */
  readonly customersSaved: number;
  /** Promotion rules created, replaced or removed because the core had a newer state (F3-10). */
  readonly promotionRulesChanged: number;
  /** The cursor after the page. */
  readonly cursor: string;
}

/**
 * Writes the changes that come from the core into the local database, and moves the cursor with them. The whole page and
 * its cursor are one local transaction, so the cursor never claims more than what was applied: if the app dies, the disk
 * fails or a change cannot be written, nothing of the page stays and the next pull asks for it again. Every change carries
 * the whole state of its entity, so applying a page twice leaves the same result (ADR 0048).
 */
export class ChangeApplier {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #readCursor: StatementSync;
  readonly #writeCursor: StatementSync;
  readonly #saveProduct: StatementSync;
  readonly #saveControls: StatementSync;
  readonly #savePrescription: StatementSync;
  readonly #removeProduct: StatementSync;
  readonly #clearBarcodes: StatementSync;
  readonly #saveBarcode: StatementSync;
  readonly #saveStaff: StatementSync;
  readonly #removeStaff: StatementSync;
  readonly #saveReview: StatementSync;
  readonly #removeReview: StatementSync;
  readonly #saveSupplier: StatementSync;
  readonly #supplierWithName: StatementSync;
  readonly #saveAccountEntry: StatementSync;
  readonly #saveLoyaltyEntry: StatementSync;
  readonly #savePromotionRule: StatementSync;
  readonly #removePromotionRule: StatementSync;
  readonly #customers: Pick<CustomerBook, 'applyFromCore'> | null;
  readonly #compositions: CompositionWriter;

  /**
   * @param store the open local database
   * @param tenantId the business of this register; the changes are written under it
   * @param customers where the customers of the core are written; without it a customer change stops the pull, because
   *   skipping it would lose it once the cursor moves past it
   */
  constructor(store: LocalStore, tenantId: string, customers: Pick<CustomerBook, 'applyFromCore'> | null = null) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#customers = customers;
    this.#compositions = new CompositionWriter(store, tenantId);
    this.#readCursor = store.prepare('SELECT cursor FROM sync_pull_state WHERE tenant_id = ?');
    this.#writeCursor = store.prepare(`
      INSERT INTO sync_pull_state (tenant_id, cursor, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at
    `);
    // A product that arrives is the state of the core, so it also stops being a sample product.
    this.#saveControls = store.prepare('UPDATE product SET stock_tracking = ?, age_restricted = ? WHERE tenant_id = ? AND id = ?');
    this.#savePrescription = store.prepare('UPDATE product SET prescription = ? WHERE tenant_id = ? AND id = ?');
    this.#saveProduct = store.prepare(`
      INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, is_sample)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT (id) DO UPDATE SET
        name = excluded.name, base_unit = excluded.base_unit, unit_price_e4 = excluded.unit_price_e4,
        tax_factor = excluded.tax_factor, tax_rate_bp = excluded.tax_rate_bp, is_sample = 0
      WHERE product.tenant_id = excluded.tenant_id
    `);
    this.#removeProduct = store.prepare('DELETE FROM product WHERE tenant_id = ? AND id = ?');
    this.#clearBarcodes = store.prepare('DELETE FROM product_barcode WHERE tenant_id = ? AND product_id = ?');
    // A code that moved to another product follows the newest state.
    this.#saveBarcode = store.prepare(`
      INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, code) DO UPDATE SET product_id = excluded.product_id
    `);
    this.#saveStaff = store.prepare(`
      INSERT INTO staff_permission (id, tenant_id, display_name, role, permissions, is_active) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, role = excluded.role,
        permissions = excluded.permissions, is_active = excluded.is_active
      WHERE staff_permission.tenant_id = excluded.tenant_id
    `);
    this.#removeStaff = store.prepare('DELETE FROM staff_permission WHERE tenant_id = ? AND id = ?');
    this.#saveReview = store.prepare(`
      INSERT INTO operation_review (id, tenant_id, kind, resolution, operation_type, reason, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, resolution = excluded.resolution, operation_type = excluded.operation_type,
        reason = excluded.reason, resolved_at = excluded.resolved_at
      WHERE operation_review.tenant_id = excluded.tenant_id
    `);
    this.#removeReview = store.prepare('DELETE FROM operation_review WHERE tenant_id = ? AND id = ?');
    // A supplier from the core wins only with a newer revision, so this register's own change coming back changes nothing.
    this.#saveSupplier = store.prepare(`
      INSERT INTO supplier (id, tenant_id, name, contact, notes, is_active, payment_terms_days, lead_time_days, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, contact = excluded.contact, notes = excluded.notes, is_active = excluded.is_active,
        payment_terms_days = excluded.payment_terms_days, lead_time_days = excluded.lead_time_days, revision = excluded.revision,
        updated_at = excluded.updated_at
      WHERE supplier.revision < excluded.revision AND supplier.tenant_id = excluded.tenant_id
    `);
    // An account entry never changes: the first copy stays, so this register's own entries coming back change nothing.
    this.#saveAccountEntry = store.prepare(`
      INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, sale_id, method, reference)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO NOTHING
    `);
    // A points movement never changes either; a second expire of a lot or earn of a sale, written by another register,
    // breaks a unique index of the ledger and is skipped, so the balance counts it once (ADR 0101). Only uniqueness is
    // skipped: a movement that breaks a rule of the ledger fails the page instead of vanishing.
    this.#saveLoyaltyEntry = store.prepare(`
      INSERT INTO loyalty_entry (id, tenant_id, customer_id, kind, points, occurred_at, expires_at, lot_id, sale_id, return_id,
                                 account_payment_id, value_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `);
    // A rule from the core wins only with a newer revision, so a page applied twice, or an older copy, changes nothing.
    this.#savePromotionRule = store.prepare(`
      INSERT INTO promotion_rule (id, tenant_id, revision, definition, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, definition = excluded.definition, updated_at = excluded.updated_at
      WHERE promotion_rule.revision < excluded.revision AND promotion_rule.tenant_id = excluded.tenant_id
    `);
    this.#removePromotionRule = store.prepare('DELETE FROM promotion_rule WHERE tenant_id = ? AND id = ?');
    this.#supplierWithName = store.prepare('SELECT id FROM supplier WHERE tenant_id = ? AND name = ? COLLATE NOCASE');
  }

  /**
   * Reads the cursor to send to the core.
   *
   * @returns the number of the last change applied, as text, or `0` if this register never pulled
   */
  currentCursor(): string {
    const row = this.#readCursor.get(this.#tenantId) as unknown as { cursor: string } | undefined;
    return row?.cursor ?? INITIAL_CURSOR;
  }

  /**
   * Forgets the cursor, for when the core says it is ahead of what the core has (a core restored from a backup). The next
   * pull starts over, which is safe because every change is the whole state of its entity.
   */
  resetCursor(): void {
    this.#store.transaction(() => {
      this.#writeCursor.run(this.#tenantId, INITIAL_CURSOR, new Date().toISOString());
    });
  }

  /**
   * Applies a page and its cursor, all or nothing.
   *
   * @param page a page that already passed `parsePullResponse`
   * @returns what changed and the new cursor
   * @throws SyncProtocolError if the page would move the cursor backwards, so a core that went back is noticed
   * @throws Error whatever the local database throws; nothing of the page is kept then
   */
  apply(page: PullPage): ApplyOutcome {
    return this.#store.transaction(() => {
      const cursor = this.currentCursor();
      if (isCursorBehind(page.nextCursor, cursor)) {
        throw new SyncProtocolError(`it would move the cursor back from ${cursor} to ${page.nextCursor}`);
      }
      const totals = { productsSaved: 0, productsRemoved: 0, staffSaved: 0, reviewsSaved: 0, suppliersSaved: 0, customersSaved: 0, promotionRulesChanged: 0 };
      for (const change of page.changes) {
        this.#applyChange(change, totals);
      }
      this.#writeCursor.run(this.#tenantId, page.nextCursor, new Date().toISOString());
      return { ...totals, cursor: page.nextCursor };
    });
  }

  #applyChange(
    change: PullChange,
    totals: { -readonly [K in Exclude<keyof ApplyOutcome, 'cursor'>]: number },
  ): void {
    if (change.entityType === 'customer') {
      if (change.deleted) {
        throw new SyncProtocolError('a customer is never deleted: an erased one arrives with its data empty');
      }
      if (this.#customers === null) {
        throw new SyncProtocolError('this register cannot keep customers yet');
      }
      if (this.#customers.applyFromCore(change.entityId, change.payload)) {
        totals.customersSaved += 1;
      }
      return;
    }
    if (change.entityType === 'account_entry') {
      if (change.deleted) {
        throw new SyncProtocolError('an account entry is never deleted');
      }
      const { customerId, kind, amountCents, occurredAt, saleId, method } = change.payload;
      // The core does not send the reference of a payment; another register's transfer is kept with a placeholder.
      const reference = method === null || method === 'cash' ? null : 'core';
      this.#saveAccountEntry.run(change.entityId, this.#tenantId, customerId, kind, amountCents, occurredAt, saleId, method, reference);
      return;
    }
    if (change.entityType === 'loyalty_entry') {
      if (change.deleted) {
        throw new SyncProtocolError('a loyalty entry is never deleted');
      }
      const entry = change.payload;
      this.#saveLoyaltyEntry.run(
        change.entityId,
        this.#tenantId,
        entry.customerId,
        entry.kind,
        entry.points,
        entry.occurredAt,
        entry.expiresAt,
        entry.lotId,
        entry.saleId,
        entry.returnId,
        entry.accountPaymentId,
        entry.valueCents,
      );
      return;
    }
    if (change.entityType === 'promotion_rule') {
      totals.promotionRulesChanged += this.#applyPromotionRule(change);
      return;
    }
    if (change.entityType === 'supplier') {
      // A supplier is given up, never deleted, because sent orders point at it; a tombstone is ignored.
      if (!change.deleted) {
        totals.suppliersSaved += this.#applySupplier(change.entityId, change.payload);
      }
      return;
    }
    if (change.entityType === 'product') {
      if (change.deleted) {
        // The barcodes go with the product (cascade), and the search index follows through its trigger.
        totals.productsRemoved += Number(this.#removeProduct.run(this.#tenantId, change.entityId).changes);
        this.#compositions.clear(change.entityId);
        return;
      }
      const { name, baseUnit, unitPriceE4, taxFactor, taxRateBp, barcodes, tracking, ageRestricted, prescription, composition } = change.payload;
      this.#saveProduct.run(change.entityId, this.#tenantId, name, baseUnit, unitPriceE4, taxFactor, taxRateBp);
      // A core older than F4-16 sends no controls, so the register keeps the ones it has (ADR 0148).
      if (tracking !== undefined && ageRestricted !== undefined) {
        this.#saveControls.run(tracking, ageRestricted ? 1 : 0, this.#tenantId, change.entityId);
      }
      // A core older than V59 sends no prescription rule, so the register keeps its own (ADR 0158).
      if (prescription !== undefined) {
        this.#savePrescription.run(prescription, this.#tenantId, change.entityId);
      }
      // A core older than V51 sends no composition, so the register keeps the one it has (ADR 0152).
      if (composition !== undefined) {
        this.#compositions.replace(change.entityId, composition);
      }
      this.#clearBarcodes.run(this.#tenantId, change.entityId);
      for (const code of barcodes) {
        this.#saveBarcode.run(this.#tenantId, code, change.entityId);
      }
      totals.productsSaved += 1;
      return;
    }
    if (change.entityType === 'review_resolution') {
      if (change.deleted) {
        this.#removeReview.run(this.#tenantId, change.entityId);
        return;
      }
      const { kind, resolution, operationType, reason, resolvedAt } = change.payload;
      this.#saveReview.run(change.entityId, this.#tenantId, kind, resolution, operationType, reason, resolvedAt);
      totals.reviewsSaved += 1;
      return;
    }
    if (change.deleted) {
      this.#removeStaff.run(this.#tenantId, change.entityId);
      return;
    }
    const { displayName, role, permissions, active } = change.payload;
    this.#saveStaff.run(change.entityId, this.#tenantId, displayName, role, JSON.stringify(permissions), active ? 1 : 0);
    totals.staffSaved += 1;
  }

  /** Keeps a newer rule of the core, or removes a deleted one. */
  #applyPromotionRule(change: Extract<PullChange, { entityType: 'promotion_rule' }>): number {
    if (change.deleted) {
      return Number(this.#removePromotionRule.run(this.#tenantId, change.entityId).changes);
    }
    const { revision, definition } = change.payload;
    const now = new Date().toISOString();
    return Number(this.#savePromotionRule.run(change.entityId, this.#tenantId, revision, JSON.stringify(definition), now).changes);
  }

  /** Keeps a newer supplier of the core. A name another local supplier has is left alone, so the unique name never breaks. */
  #applySupplier(supplierId: string, state: SupplierPullState): number {
    const sameName = this.#supplierWithName.get(this.#tenantId, state.name) as unknown as { id: string } | undefined;
    if (sameName !== undefined && sameName.id !== supplierId) {
      return 0;
    }
    const now = new Date().toISOString();
    const written = this.#saveSupplier.run(
      supplierId,
      this.#tenantId,
      state.name,
      state.contact,
      state.notes,
      state.isActive ? 1 : 0,
      state.paymentTermsDays,
      state.leadTimeDays,
      state.revision,
      now,
      now,
    );
    return Number(written.changes);
  }
}
