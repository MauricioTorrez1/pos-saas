/** One change to the local database schema. */
export interface Migration {
  /** Position in the list, starting at 1. It becomes the schema version once applied. */
  readonly version: number;
  /** Short name that appears in errors and in `schema_history`. */
  readonly name: string;
  /** Statements to run. They must not manage transactions: the runner wraps them in one. */
  readonly sql: string;
}

/**
 * Every schema change, in order. Registers in the field update when they can, so a migration that
 * has shipped never changes: a correction is a new migration at the end of the list.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'create_schema_history',
    // Describes this device's copy of the schema rather than the business, so it has no tenant_id.
    sql: `
      CREATE TABLE schema_history (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        app_version TEXT NOT NULL,
        applied_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 2,
    name: 'create_catalog',
    // local_rowid is explicit because VACUUM may renumber an implicit rowid, and the search index points at it.
    sql: `
      CREATE TABLE product (
        local_rowid INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        base_unit TEXT NOT NULL CHECK (base_unit IN ('piece', 'meter', 'kilogram', 'liter')),
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 >= 0),
        tax_factor TEXT NOT NULL CHECK (tax_factor IN ('rate', 'exempt')),
        tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
        is_sample INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
        CHECK (tax_factor = 'rate' OR tax_rate_bp = 0)
      ) STRICT;

      CREATE TABLE product_barcode (
        tenant_id TEXT NOT NULL,
        code TEXT NOT NULL,
        product_id TEXT NOT NULL REFERENCES product (id) ON DELETE CASCADE,
        PRIMARY KEY (tenant_id, code)
      ) STRICT, WITHOUT ROWID;

      CREATE INDEX product_barcode_by_product ON product_barcode (product_id);

      CREATE VIRTUAL TABLE product_search USING fts5(
        name,
        content = 'product',
        content_rowid = 'local_rowid',
        tokenize = 'unicode61 remove_diacritics 2',
        prefix = '2 3'
      );

      CREATE TRIGGER product_search_after_insert AFTER INSERT ON product BEGIN
        INSERT INTO product_search (rowid, name) VALUES (new.local_rowid, new.name);
      END;

      CREATE TRIGGER product_search_after_delete AFTER DELETE ON product BEGIN
        INSERT INTO product_search (product_search, rowid, name) VALUES ('delete', old.local_rowid, old.name);
      END;

      CREATE TRIGGER product_search_after_rename AFTER UPDATE OF name ON product BEGIN
        INSERT INTO product_search (product_search, rowid, name) VALUES ('delete', old.local_rowid, old.name);
        INSERT INTO product_search (rowid, name) VALUES (new.local_rowid, new.name);
      END;
    `,
  },
  {
    version: 3,
    name: 'create_register_appearance',
    // The allowed colors and sizes live in code, so offering a new one does not need a table rebuild.
    sql: `
      CREATE TABLE register_appearance (
        tenant_id TEXT PRIMARY KEY,
        business_name TEXT NOT NULL,
        accent TEXT NOT NULL,
        text_size TEXT NOT NULL,
        theme TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 4,
    name: 'create_sales',
    // The states and payment methods live in triggers and code rather than in CHECK constraints, because a later
    // migration can replace a trigger, while changing a CHECK means rebuilding the table (ADR 0025). product_id has no
    // foreign key: a line is a record of what was sold, and it must outlive a product removed from the catalog.
    sql: `
      CREATE TABLE sale (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        occurred_at TEXT NOT NULL,
        resolved_at TEXT,
        CHECK (subtotal_cents + tax_cents = total_cents),
        UNIQUE (tenant_id, idempotency_key)
      ) STRICT;

      CREATE INDEX sale_pending ON sale (tenant_id, id) WHERE status = 'pending_payment';

      CREATE TABLE sale_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 >= 0),
        tax_factor TEXT NOT NULL CHECK (tax_factor IN ('rate', 'exempt')),
        tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
        CHECK (tax_factor = 'rate' OR tax_rate_bp = 0),
        CHECK (subtotal_cents + tax_cents = line_total_cents),
        UNIQUE (sale_id, line_number)
      ) STRICT;

      CREATE TABLE payment (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        method TEXT NOT NULL CHECK (length(method) > 0),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reference TEXT,
        recorded_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX payment_by_sale ON payment (sale_id);

      CREATE VIEW counted_sale AS
        SELECT id, tenant_id, subtotal_cents, tax_cents, total_cents, occurred_at FROM sale WHERE status = 'completed';

      CREATE TRIGGER sale_starts_pending BEFORE INSERT ON sale
      WHEN NEW.status <> 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a sale must start as pending_payment'); END;

      CREATE TRIGGER sale_follows_state_machine BEFORE UPDATE OF status ON sale
      WHEN NOT (OLD.status = 'pending_payment' AND NEW.status IN ('completed', 'cancelled'))
      BEGIN SELECT RAISE(ABORT, 'invalid sale transition'); END;

      CREATE TRIGGER sale_completes_fully_paid BEFORE UPDATE OF status ON sale
      WHEN NEW.status = 'completed'
        AND (SELECT coalesce(sum(amount_cents), 0) FROM payment WHERE sale_id = NEW.id) <> OLD.total_cents
      BEGIN SELECT RAISE(ABORT, 'the payments of a completed sale must add up to its total'); END;

      CREATE TRIGGER sale_freezes_once_resolved BEFORE UPDATE ON sale
      WHEN OLD.status <> 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a resolved sale never changes'); END;

      CREATE TRIGGER sale_keeps_its_facts
      BEFORE UPDATE OF id, tenant_id, idempotency_key, subtotal_cents, tax_cents, total_cents, occurred_at ON sale
      BEGIN SELECT RAISE(ABORT, 'the amounts and identity of a sale never change'); END;

      CREATE TRIGGER sale_is_never_deleted BEFORE DELETE ON sale
      BEGIN SELECT RAISE(ABORT, 'a sale is never deleted: cancel it instead'); END;

      CREATE TRIGGER sale_line_only_while_pending BEFORE INSERT ON sale_line
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'lines can only be added to a pending sale'); END;

      CREATE TRIGGER sale_line_never_changes BEFORE UPDATE ON sale_line
      BEGIN SELECT RAISE(ABORT, 'a sale line never changes'); END;

      CREATE TRIGGER sale_line_is_never_deleted BEFORE DELETE ON sale_line
      BEGIN SELECT RAISE(ABORT, 'a sale line is never deleted'); END;

      CREATE TRIGGER payment_only_while_pending BEFORE INSERT ON payment
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'payments can only be added to a pending sale'); END;

      CREATE TRIGGER payment_never_changes BEFORE UPDATE ON payment
      BEGIN SELECT RAISE(ABORT, 'a payment never changes'); END;

      CREATE TRIGGER payment_is_never_deleted BEFORE DELETE ON payment
      BEGIN SELECT RAISE(ABORT, 'a payment is never deleted'); END;
    `,
  },
  {
    version: 5,
    name: 'validate_payment_methods',
    // The methods live in a trigger rather than a CHECK, so E1-12 can add card_manual by replacing it (ADR 0026).
    sql: `
      CREATE TRIGGER payment_has_known_method BEFORE INSERT ON payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      CREATE TRIGGER payment_transfer_has_reference BEFORE INSERT ON payment
      WHEN NEW.method = 'transfer' AND length(trim(coalesce(NEW.reference, ''))) = 0
      BEGIN SELECT RAISE(ABORT, 'a transfer needs its reference'); END;
    `,
  },
  {
    version: 6,
    name: 'add_sale_folio',
    // The short folio of the ticket. Only completed sales get one, so cancelled sales leave no gap, and it never changes
    // (ADR 0027).
    sql: `
      ALTER TABLE sale ADD COLUMN folio INTEGER CHECK (folio IS NULL OR folio >= 1);

      CREATE UNIQUE INDEX sale_folio_per_business ON sale (tenant_id, folio) WHERE folio IS NOT NULL;

      CREATE TRIGGER sale_completes_with_folio BEFORE UPDATE OF status ON sale
      WHEN NEW.status = 'completed' AND NEW.folio IS NULL
      BEGIN SELECT RAISE(ABORT, 'a completed sale needs its folio'); END;

      CREATE TRIGGER sale_folio_never_changes BEFORE UPDATE OF folio ON sale
      WHEN OLD.folio IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'the folio of a sale never changes'); END;
    `,
  },
  {
    version: 7,
    name: 'accept_manual_card_payments',
    // Replaces the triggers of migration 5, which is how ADR 0026 said a new method would arrive. A card typed on the
    // standalone terminal needs its folio, so it can be reconciled later (ADR 0028).
    sql: `
      DROP TRIGGER payment_has_known_method;
      DROP TRIGGER payment_transfer_has_reference;

      CREATE TRIGGER payment_has_known_method BEFORE INSERT ON payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      CREATE TRIGGER payment_needs_its_reference BEFORE INSERT ON payment
      WHEN NEW.method IN ('transfer', 'card_manual') AND length(trim(coalesce(NEW.reference, ''))) = 0
      BEGIN SELECT RAISE(ABORT, 'a transfer or a card payment needs its reference'); END;
    `,
  },
  {
    version: 8,
    name: 'create_app_user',
    // The people who sign in with a PIN, with or without internet (ADR 0006, ADR 0029). The PIN is only kept as a hash. A
    // person is deactivated, never deleted, because their sales and cuts keep their name.
    sql: `
      CREATE TABLE app_user (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        role TEXT NOT NULL,
        pin_hash TEXT NOT NULL CHECK (length(pin_hash) > 0),
        failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
        locked_until TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, name)
      ) STRICT;

      CREATE TRIGGER app_user_has_known_role BEFORE INSERT ON app_user
      WHEN NEW.role NOT IN ('owner', 'cashier')
      BEGIN SELECT RAISE(ABORT, 'unknown role'); END;

      CREATE TRIGGER app_user_keeps_its_identity BEFORE UPDATE OF id, tenant_id, name, role ON app_user
      BEGIN SELECT RAISE(ABORT, 'the identity and role of a user never change'); END;

      CREATE TRIGGER app_user_is_never_deleted BEFORE DELETE ON app_user
      BEGIN SELECT RAISE(ABORT, 'a user is never deleted: deactivate them instead'); END;
    `,
  },
  {
    version: 9,
    name: 'create_cash_sessions_and_returns',
    // A cash session is the stretch between opening the register with a float and the cut (ADR 0029). Only one can be open
    // per business. Sales point at the session they were made in and at who made them, and the returns have their own
    // tables because a completed sale never changes: a refund is a record next to it (ADR 0030).
    sql: `
      CREATE TABLE cash_session (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        opened_by TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        opening_float_cents INTEGER NOT NULL CHECK (opening_float_cents >= 0),
        closed_by TEXT,
        closed_at TEXT
      ) STRICT;

      CREATE UNIQUE INDEX cash_session_one_open ON cash_session (tenant_id) WHERE closed_at IS NULL;

      CREATE TRIGGER cash_session_keeps_its_opening BEFORE UPDATE OF id, tenant_id, opened_by, opened_at, opening_float_cents ON cash_session
      BEGIN SELECT RAISE(ABORT, 'how a cash session opened never changes'); END;

      CREATE TRIGGER cash_session_freezes_once_closed BEFORE UPDATE ON cash_session
      WHEN OLD.closed_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a closed cash session never changes'); END;

      CREATE TRIGGER cash_session_is_never_deleted BEFORE DELETE ON cash_session
      BEGIN SELECT RAISE(ABORT, 'a cash session is never deleted'); END;

      CREATE TABLE cash_movement (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES cash_session (id),
        kind TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
        recorded_by TEXT NOT NULL,
        authorized_by TEXT,
        recorded_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX cash_movement_by_session ON cash_movement (session_id);

      CREATE TRIGGER cash_movement_has_known_kind BEFORE INSERT ON cash_movement
      WHEN NEW.kind NOT IN ('in', 'out')
      BEGIN SELECT RAISE(ABORT, 'a cash movement is an entry or an exit'); END;

      CREATE TRIGGER cash_movement_only_while_open BEFORE INSERT ON cash_movement
      WHEN (SELECT closed_at FROM cash_session WHERE id = NEW.session_id) IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'cash movements can only be added to an open cash session'); END;

      CREATE TRIGGER cash_movement_never_changes BEFORE UPDATE ON cash_movement
      BEGIN SELECT RAISE(ABORT, 'a cash movement never changes'); END;

      CREATE TRIGGER cash_movement_is_never_deleted BEFORE DELETE ON cash_movement
      BEGIN SELECT RAISE(ABORT, 'a cash movement is never deleted'); END;

      CREATE TABLE register_setting (
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (tenant_id, name)
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE cash_cut (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL UNIQUE REFERENCES cash_session (id),
        cut_by TEXT NOT NULL,
        cut_at TEXT NOT NULL,
        expected_cash_cents INTEGER NOT NULL,
        counted_cash_cents INTEGER NOT NULL CHECK (counted_cash_cents >= 0),
        expected_card_cents INTEGER NOT NULL,
        counted_card_cents INTEGER NOT NULL CHECK (counted_card_cents >= 0),
        expected_transfer_cents INTEGER NOT NULL,
        counted_transfer_cents INTEGER NOT NULL CHECK (counted_transfer_cents >= 0),
        denominations TEXT NOT NULL,
        reason TEXT
      ) STRICT;

      CREATE TRIGGER cash_cut_never_changes BEFORE UPDATE ON cash_cut
      BEGIN SELECT RAISE(ABORT, 'a cash cut never changes'); END;

      CREATE TRIGGER cash_cut_is_never_deleted BEFORE DELETE ON cash_cut
      BEGIN SELECT RAISE(ABORT, 'a cash cut is never deleted'); END;

      CREATE TRIGGER cash_cut_explains_a_difference BEFORE INSERT ON cash_cut
      WHEN (NEW.expected_cash_cents <> NEW.counted_cash_cents
        OR NEW.expected_card_cents <> NEW.counted_card_cents
        OR NEW.expected_transfer_cents <> NEW.counted_transfer_cents)
        AND length(trim(coalesce(NEW.reason, ''))) = 0
      BEGIN SELECT RAISE(ABORT, 'a cut that does not balance needs its reason'); END;

      ALTER TABLE sale ADD COLUMN cash_session_id TEXT REFERENCES cash_session (id);
      ALTER TABLE sale ADD COLUMN cashier_id TEXT;

      CREATE TRIGGER sale_only_in_open_session BEFORE INSERT ON sale
      WHEN NEW.cash_session_id IS NOT NULL
        AND (SELECT closed_at FROM cash_session WHERE id = NEW.cash_session_id) IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a sale can only start in an open cash session'); END;

      CREATE TABLE sale_return (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        cash_session_id TEXT NOT NULL REFERENCES cash_session (id),
        requested_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX sale_return_by_sale ON sale_return (sale_id);
      CREATE INDEX sale_return_by_session ON sale_return (cash_session_id);

      CREATE TABLE sale_return_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        return_id TEXT NOT NULL REFERENCES sale_return (id),
        sale_line_id TEXT NOT NULL REFERENCES sale_line (id),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        refund_cents INTEGER NOT NULL CHECK (refund_cents > 0)
      ) STRICT;

      CREATE INDEX sale_return_line_by_line ON sale_return_line (sale_line_id);

      CREATE TABLE refund_payment (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        return_id TEXT NOT NULL REFERENCES sale_return (id),
        method TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reference TEXT
      ) STRICT;

      CREATE INDEX refund_payment_by_return ON refund_payment (return_id);

      CREATE TRIGGER refund_payment_has_known_method BEFORE INSERT ON refund_payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      CREATE TRIGGER sale_return_never_changes BEFORE UPDATE ON sale_return
      BEGIN SELECT RAISE(ABORT, 'a return never changes'); END;

      CREATE TRIGGER sale_return_is_never_deleted BEFORE DELETE ON sale_return
      BEGIN SELECT RAISE(ABORT, 'a return is never deleted'); END;

      CREATE TRIGGER sale_return_line_never_changes BEFORE UPDATE ON sale_return_line
      BEGIN SELECT RAISE(ABORT, 'a return line never changes'); END;

      CREATE TRIGGER sale_return_line_is_never_deleted BEFORE DELETE ON sale_return_line
      BEGIN SELECT RAISE(ABORT, 'a return line is never deleted'); END;

      CREATE TRIGGER refund_payment_never_changes BEFORE UPDATE ON refund_payment
      BEGIN SELECT RAISE(ABORT, 'a refund payment never changes'); END;

      CREATE TRIGGER refund_payment_is_never_deleted BEFORE DELETE ON refund_payment
      BEGIN SELECT RAISE(ABORT, 'a refund payment is never deleted'); END;
    `,
  },
  {
    version: 10,
    name: 'create_stock_movements',
    // Stock is the sum of an immutable ledger, never a column that is updated (ADR 0003, ADR 0031). The same source cannot
    // post the same movement twice, so importing a file again or syncing a sale twice adds nothing.
    sql: `
      CREATE TABLE stock_movement (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        type TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli <> 0),
        unit_cost_e6 INTEGER CHECK (unit_cost_e6 IS NULL OR unit_cost_e6 >= 0),
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE UNIQUE INDEX stock_movement_once_per_source ON stock_movement (tenant_id, source, source_id, product_id);
      CREATE INDEX stock_movement_by_product ON stock_movement (tenant_id, product_id);

      CREATE TRIGGER stock_movement_has_known_type BEFORE INSERT ON stock_movement
      WHEN NEW.type NOT IN ('opening_balance', 'sale', 'return', 'adjustment', 'waste')
      BEGIN SELECT RAISE(ABORT, 'unknown stock movement type'); END;

      CREATE TRIGGER stock_movement_never_changes BEFORE UPDATE ON stock_movement
      BEGIN SELECT RAISE(ABORT, 'a stock movement never changes'); END;

      CREATE TRIGGER stock_movement_is_never_deleted BEFORE DELETE ON stock_movement
      BEGIN SELECT RAISE(ABORT, 'a stock movement is never deleted'); END;
    `,
  },
  {
    version: 11,
    name: 'create_audit_log',
    // Who did something sensitive, when, and what: a stock adjustment, a loss, a price typed by hand (RF-030, RF-040). It
    // is only added to, never edited or deleted, so it can be trusted.
    sql: `
      CREATE TABLE audit_log (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (length(action) > 0),
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        detail TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX audit_log_by_entity ON audit_log (tenant_id, entity, entity_id);

      CREATE TRIGGER audit_log_never_changes BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'the audit log never changes'); END;

      CREATE TRIGGER audit_log_is_never_deleted BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'the audit log is never deleted'); END;
    `,
  },
  {
    version: 12,
    name: 'create_sync_outbox',
    // What has to reach the core, in the order it happened (ADR 0040). It is written in the same transaction as the change
    // it describes, so a change never lacks its operation and an operation never describes a change that was undone.
    // device_seq is AUTOINCREMENT so a number is never reused, even after rows are pruned: the core orders by it, never by
    // the clock. op_id is the idempotency key. Only the delivery columns change after the insert.
    sql: `
      CREATE TABLE sync_outbox (
        device_seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (length(type) > 0),
        schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
        occurred_at TEXT NOT NULL,
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered')),
        server_status TEXT CHECK (server_status IN ('accepted', 'duplicate', 'quarantined')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error TEXT,
        last_attempt_at TEXT,
        delivered_at TEXT,
        CHECK ((status = 'delivered') = (server_status IS NOT NULL))
      ) STRICT;

      CREATE INDEX sync_outbox_pending ON sync_outbox (tenant_id, device_seq) WHERE status = 'pending';

      CREATE TRIGGER sync_outbox_keeps_its_content BEFORE UPDATE OF device_seq, op_id, tenant_id, type, schema_version, occurred_at, payload ON sync_outbox
      BEGIN SELECT RAISE(ABORT, 'an operation never changes after it is queued'); END;

      CREATE TRIGGER sync_outbox_never_goes_back BEFORE UPDATE ON sync_outbox
      WHEN OLD.status = 'delivered'
      BEGIN SELECT RAISE(ABORT, 'a delivered operation never changes'); END;

      CREATE TRIGGER sync_outbox_is_never_deleted BEFORE DELETE ON sync_outbox
      BEGIN SELECT RAISE(ABORT, 'an operation is never deleted from the outbox'); END;
    `,
  },
  {
    version: 13,
    name: 'create_product_price_change',
    // Every price the owner replaced, in order (E1-39, ADR 0047). A sale line keeps the price it was sold at, so this is not
    // needed to read the past: it lets a sale that was being rung up when the price changed keep the price its lines show,
    // and it is the structured record next to the free text of the audit log. Only added to, like the audit log.
    sql: `
      CREATE TABLE product_price_change (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        previous_unit_price_e4 INTEGER NOT NULL CHECK (previous_unit_price_e4 >= 0),
        new_unit_price_e4 INTEGER NOT NULL CHECK (new_unit_price_e4 > 0 AND new_unit_price_e4 <> previous_unit_price_e4),
        changed_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX product_price_change_by_product ON product_price_change (tenant_id, product_id);

      CREATE TRIGGER product_price_change_never_changes BEFORE UPDATE ON product_price_change
      BEGIN SELECT RAISE(ABORT, 'a price change never changes'); END;

      CREATE TRIGGER product_price_change_is_never_deleted BEFORE DELETE ON product_price_change
      BEGIN SELECT RAISE(ABORT, 'a price change is never deleted'); END;
    `,
  },
  {
    version: 14,
    name: 'create_sync_pull_state',
    // What came down from the core (E1-18, ADR 0048). sync_pull_state holds the cursor: the number of the last change of the
    // core this register applied, kept as text because the register never computes with it. It is changed in the same
    // transaction as the changes it covers, so the cursor never claims more than what was applied. staff_permission is what
    // the core says each person may do; the PIN sign-in table app_user stays apart because it holds the PIN hash, which the
    // core never sees.
    sql: `
      CREATE TABLE sync_pull_state (
        tenant_id TEXT PRIMARY KEY,
        cursor TEXT NOT NULL DEFAULT '0' CHECK (cursor GLOB '[0-9]*' AND cursor NOT GLOB '*[^0-9]*'),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE staff_permission (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
        role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
        permissions TEXT NOT NULL CHECK (json_valid(permissions)),
        is_active INTEGER NOT NULL CHECK (is_active IN (0, 1))
      ) STRICT;
    `,
  },
  {
    version: 15,
    name: 'add_product_administration',
    // What the register needs to add and edit products itself (E1-42, E1-43, ADR 0057 and ADR 0058). is_active is the logical
    // delete: a product that was given up is hidden from the sale and kept for the history, because sale lines, the ledger
    // and the audit log point at it. unit_cost_e6 is the cost the owner typed, in millionths of a peso, and the margin prefers
    // it over the last cost of the ledger. revision goes up on every change of a product, so a screen can tell that the product
    // changed while it was being edited; a trigger does it, so no path that updates a product can forget.
    sql: `
      ALTER TABLE product ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1));
      ALTER TABLE product ADD COLUMN unit_cost_e6 INTEGER CHECK (unit_cost_e6 IS NULL OR unit_cost_e6 >= 0);
      ALTER TABLE product ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);

      CREATE TRIGGER product_bumps_its_revision
      AFTER UPDATE OF name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, unit_cost_e6, is_active ON product
      BEGIN
        UPDATE product SET revision = revision + 1 WHERE local_rowid = NEW.local_rowid;
      END;
    `,
  },
  {
    version: 16,
    name: 'create_operation_review',
    // What the owner decided about an operation or a price change of this register that the core could not apply as it
    // arrived (E1-19, ADR 0055). The id is the opId of the operation, or the changeId of the price change. It only informs:
    // a rejected sale is never removed from the register, because the register keeps its own records.
    sql: `
      CREATE TABLE operation_review (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('quarantine', 'discrepancy')),
        resolution TEXT NOT NULL CHECK (resolution IN ('accepted', 'rejected', 'corrected')),
        operation_type TEXT NOT NULL CHECK (length(operation_type) > 0),
        reason TEXT,
        resolved_at TEXT NOT NULL,
        CHECK (resolution = 'accepted' OR reason IS NOT NULL)
      ) STRICT;
    `,
  },
  {
    version: 17,
    name: 'index_the_dashboard_queries',
    // The dashboard reads a year of sales by the moment they were resolved (E1-45, ADR 0060). Indexes only: nothing is
    // stored twice, so there is nothing to keep in step. The partial one lists the entries that carry a cost, which are few
    // next to the sales that fill the ledger.
    sql: `
      CREATE INDEX sale_by_status_and_time ON sale (tenant_id, status, resolved_at);
      CREATE INDEX sale_return_by_time ON sale_return (tenant_id, occurred_at);
      CREATE INDEX stock_movement_with_cost ON stock_movement (tenant_id, product_id) WHERE unit_cost_e6 IS NOT NULL;
    `,
  },
  {
    version: 18,
    name: 'create_purchasing',
    // What the register needs to order from a supplier (E1-44, ADR 0059). A supplier is given up and never deleted, because
    // the orders already sent point at it. supplier_code is NOCASE, so a code typed in capitals finds the same one. An order
    // keeps a copy of the supplier name, and every line a copy of the description, the barcode and the code, so a sent order
    // reads the same years later; the lines have no foreign key to the product for the same reason as a sale line. A sent
    // order and its lines never change, like the audit log, and only a draft can be discarded. An order is a document: it
    // never writes to stock_movement (the reception arrives with F2-13).
    sql: `
      CREATE TABLE supplier (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        contact TEXT,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE UNIQUE INDEX supplier_unique_name ON supplier (tenant_id, name COLLATE NOCASE);

      CREATE TABLE supplier_product_code (
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        product_id TEXT NOT NULL REFERENCES product (id) ON DELETE CASCADE,
        supplier_code TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(supplier_code)) > 0),
        list_cost_e6 INTEGER CHECK (list_cost_e6 IS NULL OR list_cost_e6 >= 0),
        purchase_unit TEXT,
        PRIMARY KEY (tenant_id, supplier_id, product_id, supplier_code)
      ) STRICT, WITHOUT ROWID;

      CREATE INDEX supplier_product_code_by_code ON supplier_product_code (tenant_id, supplier_id, supplier_code);
      CREATE INDEX supplier_product_code_by_product ON supplier_product_code (tenant_id, product_id);

      CREATE TABLE product_reorder_level (
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL REFERENCES product (id) ON DELETE CASCADE,
        minimum_milli INTEGER NOT NULL CHECK (minimum_milli > 0),
        maximum_milli INTEGER CHECK (maximum_milli IS NULL OR maximum_milli > minimum_milli),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, product_id)
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE purchase_order (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio INTEGER NOT NULL CHECK (folio >= 1),
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        supplier_name TEXT NOT NULL CHECK (length(trim(supplier_name)) > 0),
        status TEXT NOT NULL CHECK (status IN ('draft', 'sent')),
        notes TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_by TEXT,
        sent_at TEXT,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        CHECK ((status = 'sent') = (sent_at IS NOT NULL AND sent_by IS NOT NULL)),
        UNIQUE (tenant_id, folio)
      ) STRICT;

      CREATE TABLE purchase_order_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES purchase_order (id) ON DELETE CASCADE,
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        product_id TEXT NOT NULL,
        description TEXT NOT NULL CHECK (length(trim(description)) > 0),
        supplier_code TEXT,
        barcode TEXT,
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit_cost_e6 INTEGER CHECK (unit_cost_e6 IS NULL OR unit_cost_e6 >= 0),
        line_total_cents INTEGER CHECK (line_total_cents IS NULL OR line_total_cents >= 0),
        CHECK ((unit_cost_e6 IS NULL) = (line_total_cents IS NULL)),
        UNIQUE (order_id, line_number)
      ) STRICT;

      CREATE TRIGGER purchase_order_sent_never_changes BEFORE UPDATE ON purchase_order
      WHEN OLD.status = 'sent'
      BEGIN SELECT RAISE(ABORT, 'a sent order never changes'); END;

      CREATE TRIGGER purchase_order_sent_is_never_deleted BEFORE DELETE ON purchase_order
      WHEN OLD.status = 'sent'
      BEGIN SELECT RAISE(ABORT, 'a sent order is never deleted'); END;

      CREATE TRIGGER purchase_order_line_of_sent_is_never_added BEFORE INSERT ON purchase_order_line
      WHEN (SELECT status FROM purchase_order WHERE id = NEW.order_id) = 'sent'
      BEGIN SELECT RAISE(ABORT, 'the lines of a sent order never change'); END;

      CREATE TRIGGER purchase_order_line_of_sent_never_changes BEFORE UPDATE ON purchase_order_line
      WHEN (SELECT status FROM purchase_order WHERE id = OLD.order_id) = 'sent'
      BEGIN SELECT RAISE(ABORT, 'the lines of a sent order never change'); END;

      CREATE TRIGGER purchase_order_line_of_sent_is_never_deleted BEFORE DELETE ON purchase_order_line
      WHEN (SELECT status FROM purchase_order WHERE id = OLD.order_id) = 'sent'
      BEGIN SELECT RAISE(ABORT, 'the lines of a sent order never change'); END;
    `,
  },
  {
    version: 19,
    name: 'create_missing_items',
    // What customers ask for that the store does not carry (E1-49, ADR 0063). Each time is a row that never changes, like
    // a sale; item_key is the description without accents, capitals or extra spaces, so the times of the same thing are
    // counted together. What the owner decided about an item is a row of its own, and going back to pending removes it.
    sql: `
      CREATE TABLE missing_item_request (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 80),
        item_key TEXT NOT NULL CHECK (length(item_key) > 0),
        quantity INTEGER CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 99999),
        notes TEXT CHECK (notes IS NULL OR length(notes) <= 120),
        recorded_by TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX missing_item_request_by_time ON missing_item_request (tenant_id, recorded_at);

      CREATE TRIGGER missing_item_request_never_changes BEFORE UPDATE ON missing_item_request
      BEGIN SELECT RAISE(ABORT, 'a missing item request never changes'); END;

      CREATE TABLE missing_item_status (
        tenant_id TEXT NOT NULL,
        item_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('added', 'dismissed')),
        decided_by TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, item_key)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 20,
    name: 'let_missing_items_be_edited',
    // The owner asked to fix the notes of a missing item and to delete one written by mistake (E1-50, ADR 0064). Only the
    // notes may change now: what was asked for, when and by whom still never change, and a deletion is in the audit log.
    sql: `
      DROP TRIGGER missing_item_request_never_changes;

      CREATE TRIGGER missing_item_request_keeps_what_was_asked BEFORE UPDATE OF id, tenant_id, description, item_key, quantity, recorded_by, recorded_at ON missing_item_request
      BEGIN SELECT RAISE(ABORT, 'what was asked for never changes, only the notes'); END;
    `,
  },
  {
    version: 21,
    name: 'create_supplier_price_lists',
    // The price lists of the suppliers (E1-51, ADR 0068). Importing a list replaces every item of that supplier in one
    // transaction, so supplier_catalog_item only ever holds the latest list. list_cost_e6 is the cost of one purchase unit
    // before VAT, and pieces_per_unit_milli says how many base units of the product come in it, so two suppliers that sell
    // by the box and by the piece compare per piece. product_id stays null until the item is linked ("sin ligar"); the
    // links the owner makes by hand live in supplier_catalog_link, so a new list of the same supplier finds them again.
    // supplier_price_list_settings remembers how each supplier's file maps to the columns. The search index ignores
    // accents like the one of the products, so «cinta de aislar» finds «CINTA DE AISLAR 3/4"».
    sql: `
      CREATE TABLE supplier_catalog_item (
        local_rowid INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        supplier_code TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(supplier_code)) BETWEEN 1 AND 64),
        description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 200),
        purchase_unit TEXT CHECK (purchase_unit IS NULL OR length(purchase_unit) <= 60),
        pieces_per_unit_milli INTEGER NOT NULL CHECK (pieces_per_unit_milli BETWEEN 1 AND 100000000),
        list_cost_e6 INTEGER NOT NULL CHECK (list_cost_e6 BETWEEN 0 AND 1000000000000),
        product_id TEXT REFERENCES product (id) ON DELETE SET NULL,
        link_origin TEXT CHECK (link_origin IS NULL OR link_origin IN ('supplier_code', 'barcode', 'manual')),
        list_date TEXT NOT NULL CHECK (length(list_date) = 10),
        source TEXT NOT NULL CHECK (source IN ('file', 'paper')),
        UNIQUE (tenant_id, supplier_id, supplier_code)
      ) STRICT;

      CREATE INDEX supplier_catalog_item_by_product ON supplier_catalog_item (tenant_id, product_id);

      CREATE VIRTUAL TABLE supplier_catalog_search USING fts5(
        description,
        supplier_code,
        content = 'supplier_catalog_item',
        content_rowid = 'local_rowid',
        tokenize = 'unicode61 remove_diacritics 2',
        prefix = '2 3'
      );

      CREATE TRIGGER supplier_catalog_search_after_insert AFTER INSERT ON supplier_catalog_item BEGIN
        INSERT INTO supplier_catalog_search (rowid, description, supplier_code) VALUES (new.local_rowid, new.description, new.supplier_code);
      END;

      CREATE TRIGGER supplier_catalog_search_after_delete AFTER DELETE ON supplier_catalog_item BEGIN
        INSERT INTO supplier_catalog_search (supplier_catalog_search, rowid, description, supplier_code) VALUES ('delete', old.local_rowid, old.description, old.supplier_code);
      END;

      CREATE TRIGGER supplier_catalog_search_after_update AFTER UPDATE OF description, supplier_code ON supplier_catalog_item BEGIN
        INSERT INTO supplier_catalog_search (supplier_catalog_search, rowid, description, supplier_code) VALUES ('delete', old.local_rowid, old.description, old.supplier_code);
        INSERT INTO supplier_catalog_search (rowid, description, supplier_code) VALUES (new.local_rowid, new.description, new.supplier_code);
      END;

      CREATE TABLE supplier_catalog_link (
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        supplier_code TEXT NOT NULL COLLATE NOCASE,
        product_id TEXT NOT NULL REFERENCES product (id) ON DELETE CASCADE,
        linked_by TEXT NOT NULL,
        linked_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, supplier_id, supplier_code)
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE supplier_price_list_settings (
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        column_mapping TEXT NOT NULL CHECK (json_valid(column_mapping)),
        costs_include_vat INTEGER NOT NULL CHECK (costs_include_vat IN (0, 1)),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, supplier_id)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 22,
    name: 'create_expenses',
    // The operating expenses of the business: rent, power, wages (E1-56, ADR 0072). An expense never changes and is never
    // deleted: a mistake is voided once, with a reason. One paid from the drawer points at the cash movement written with
    // it, so the cut subtracts it once and the income statement counts it once.
    sql: `
      CREATE TABLE expense (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        concept TEXT NOT NULL CHECK (length(trim(concept)) BETWEEN 1 AND 40),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        expense_day TEXT NOT NULL CHECK (expense_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        note TEXT CHECK (note IS NULL OR length(note) <= 120),
        paid_from_drawer INTEGER NOT NULL CHECK (paid_from_drawer IN (0, 1)),
        cash_movement_id TEXT REFERENCES cash_movement (id),
        recorded_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        voided_by TEXT,
        voided_at TEXT,
        void_reason TEXT,
        CHECK ((paid_from_drawer = 1) = (cash_movement_id IS NOT NULL)),
        CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
      ) STRICT;

      CREATE INDEX expense_by_day ON expense (tenant_id, expense_day);

      CREATE TRIGGER expense_keeps_its_facts
      BEFORE UPDATE OF id, tenant_id, concept, amount_cents, expense_day, note, paid_from_drawer, cash_movement_id, recorded_by, authorized_by, recorded_at ON expense
      BEGIN SELECT RAISE(ABORT, 'what an expense says never changes: void it instead'); END;

      CREATE TRIGGER expense_is_voided_once BEFORE UPDATE OF voided_by, voided_at, void_reason ON expense
      WHEN OLD.voided_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'an expense is voided only once'); END;

      CREATE TRIGGER expense_is_never_deleted BEFORE DELETE ON expense
      BEGIN SELECT RAISE(ABORT, 'an expense is never deleted: void it instead'); END;
    `,
  },
  {
    version: 23,
    name: 'add_business_days',
    // A session may capture the sales of a recent past day (E1-60, ADR 0076). The session, its sales and their stock carry
    // that business day; a NULL day means the day the record happened, so every row written before stays as it was. A sale
    // also keeps business_at: the moment it counts in the reports, which is its recording time moved to the business day.
    // A live session and a backdated one may be open together, but never two of the same day.
    sql: `
      ALTER TABLE cash_session ADD COLUMN business_day TEXT
        CHECK (business_day IS NULL OR business_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');

      DROP INDEX cash_session_one_open;
      CREATE UNIQUE INDEX cash_session_one_open_per_day ON cash_session (tenant_id, coalesce(business_day, '')) WHERE closed_at IS NULL;

      CREATE TRIGGER cash_session_keeps_its_day BEFORE UPDATE OF business_day ON cash_session
      BEGIN SELECT RAISE(ABORT, 'the day a cash session captures never changes'); END;

      ALTER TABLE sale ADD COLUMN business_day TEXT;
      ALTER TABLE sale ADD COLUMN business_at TEXT;

      CREATE TRIGGER sale_takes_the_day_of_its_session BEFORE INSERT ON sale
      WHEN NEW.business_day IS NOT (SELECT business_day FROM cash_session WHERE id = NEW.cash_session_id)
        OR (NEW.business_day IS NULL) <> (NEW.business_at IS NULL)
      BEGIN SELECT RAISE(ABORT, 'a sale captures the day of its cash session'); END;

      CREATE TRIGGER sale_keeps_its_day BEFORE UPDATE OF business_day, business_at ON sale
      BEGIN SELECT RAISE(ABORT, 'the day a sale counts on never changes'); END;

      CREATE INDEX sale_by_status_and_business_time ON sale (tenant_id, status, coalesce(business_at, resolved_at));

      ALTER TABLE stock_movement ADD COLUMN business_day TEXT;
    `,
  },
  {
    version: 24,
    name: 'create_quotes',
    // Quotes (F2-07, ADR 0077) live apart from sales: no stock_movement, no payment, no cut ever reads them. A quote keeps
    // a copy of each product's name and price at the time it was quoted. Its lines change only while it is open; its
    // status is an append-only history, and a sale becomes the sale of one quote at most.
    sql: `
      CREATE TABLE quote (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio INTEGER NOT NULL CHECK (folio >= 1),
        idempotency_key TEXT NOT NULL,
        customer_name TEXT CHECK (customer_name IS NULL OR length(customer_name) BETWEEN 1 AND 80),
        customer_phone TEXT CHECK (customer_phone IS NULL OR length(customer_phone) BETWEEN 1 AND 20),
        notes TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 300),
        valid_until TEXT NOT NULL CHECK (valid_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, folio),
        UNIQUE (tenant_id, idempotency_key)
      ) STRICT;

      CREATE TABLE quote_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        quote_id TEXT NOT NULL REFERENCES quote (id),
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 >= 0),
        tax_factor TEXT NOT NULL CHECK (tax_factor IN ('rate', 'exempt')),
        tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        UNIQUE (quote_id, line_number)
      ) STRICT;

      CREATE TABLE quote_status (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        quote_id TEXT NOT NULL REFERENCES quote (id),
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        status TEXT NOT NULL CHECK (status IN ('draft', 'converted', 'cancelled')),
        sale_id TEXT UNIQUE REFERENCES sale (id),
        note TEXT CHECK (note IS NULL OR length(note) <= 120),
        recorded_by TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        CHECK ((status = 'converted') = (sale_id IS NOT NULL)),
        UNIQUE (quote_id, sequence)
      ) STRICT;

      CREATE TABLE quote_print (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        quote_id TEXT NOT NULL REFERENCES quote (id),
        printed_by TEXT NOT NULL,
        printed_at TEXT NOT NULL
      ) STRICT;

      CREATE TRIGGER quote_status_is_never_changed BEFORE UPDATE ON quote_status
      BEGIN SELECT RAISE(ABORT, 'the history of a quote only grows'); END;

      CREATE TRIGGER quote_status_is_never_deleted BEFORE DELETE ON quote_status
      BEGIN SELECT RAISE(ABORT, 'the history of a quote only grows'); END;

      CREATE TRIGGER quote_closes_once BEFORE INSERT ON quote_status
      WHEN (SELECT status FROM quote_status WHERE quote_id = NEW.quote_id ORDER BY sequence DESC LIMIT 1) IN ('converted', 'cancelled')
      BEGIN SELECT RAISE(ABORT, 'a sold or cancelled quote stays that way'); END;

      CREATE TRIGGER quote_line_added_only_while_open BEFORE INSERT ON quote_line
      WHEN (SELECT status FROM quote_status WHERE quote_id = NEW.quote_id ORDER BY sequence DESC LIMIT 1) IN ('converted', 'cancelled')
      BEGIN SELECT RAISE(ABORT, 'only an open quote changes its products'); END;

      CREATE TRIGGER quote_line_removed_only_while_open BEFORE DELETE ON quote_line
      WHEN (SELECT status FROM quote_status WHERE quote_id = OLD.quote_id ORDER BY sequence DESC LIMIT 1) IN ('converted', 'cancelled')
      BEGIN SELECT RAISE(ABORT, 'only an open quote changes its products'); END;

      CREATE TRIGGER quote_line_is_replaced_not_changed BEFORE UPDATE ON quote_line
      BEGIN SELECT RAISE(ABORT, 'a quote line is replaced, never changed'); END;

      CREATE TRIGGER quote_keeps_its_identity BEFORE UPDATE OF id, tenant_id, folio, idempotency_key, created_by, created_at ON quote
      BEGIN SELECT RAISE(ABORT, 'the folio and author of a quote never change'); END;

      CREATE TRIGGER quote_changes_only_while_open BEFORE UPDATE ON quote
      WHEN (SELECT status FROM quote_status WHERE quote_id = OLD.id ORDER BY sequence DESC LIMIT 1) IN ('converted', 'cancelled')
      BEGIN SELECT RAISE(ABORT, 'only an open quote changes'); END;

      CREATE TRIGGER quote_is_never_deleted BEFORE DELETE ON quote
      BEGIN SELECT RAISE(ABORT, 'a quote is cancelled, never deleted'); END;
    `,
  },
  {
    version: 25,
    name: 'resume_unfinished_days',
    // A session left without its cut belongs to the day it opened, and signing in to that day resumes it instead of opening
    // another one (E1-61, ADR 0078). session_day keeps that day: the day a backdated session captures, or the local day it
    // opened. The sessions still open are filled in here; the closed ones stay NULL, because a closed session never changes.
    // The zone of the register is America/Mexico_City, which keeps UTC-6 all year since 2022, so date(opened_at, '-6 hours')
    // is its local day for every session that can still be open. Today's drawer and a session of a past day may be open
    // together, and so may an unfinished session and a supplementary one written before this version, but never two of the
    // same day and kind. amends_cut_id ties a supplementary capture to the cut of its day, which never changes. The register
    // always writes the day of a new session; one written without it, such as by an older tool, gets it the same way.
    // A sale of a session that opened on a past day takes that day, so it counts on it.
    sql: `
      ALTER TABLE cash_session ADD COLUMN session_day TEXT
        CHECK (session_day IS NULL OR session_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
      ALTER TABLE cash_session ADD COLUMN amends_cut_id TEXT REFERENCES cash_cut (id);

      UPDATE cash_session SET session_day = coalesce(business_day, date(opened_at, '-6 hours')) WHERE closed_at IS NULL;

      DROP INDEX cash_session_one_open_per_day;
      CREATE UNIQUE INDEX cash_session_one_open_per_day_and_kind ON cash_session (tenant_id, session_day, business_day IS NULL)
        WHERE closed_at IS NULL;

      CREATE TRIGGER cash_session_captures_its_own_day BEFORE INSERT ON cash_session
      WHEN NEW.business_day IS NOT NULL AND NEW.session_day IS NOT NULL AND NEW.session_day IS NOT NEW.business_day
      BEGIN SELECT RAISE(ABORT, 'a backdated cash session belongs to the day it captures'); END;

      CREATE TRIGGER cash_session_gets_its_day AFTER INSERT ON cash_session
      WHEN NEW.session_day IS NULL AND NEW.closed_at IS NULL
      BEGIN
        UPDATE cash_session SET session_day = coalesce(NEW.business_day, date(NEW.opened_at, '-6 hours')) WHERE id = NEW.id;
      END;

      CREATE TRIGGER cash_session_keeps_its_session_day BEFORE UPDATE OF session_day, amends_cut_id ON cash_session
      WHEN OLD.session_day IS NOT NULL OR OLD.amends_cut_id IS NOT NULL OR NEW.amends_cut_id IS NOT OLD.amends_cut_id
      BEGIN SELECT RAISE(ABORT, 'the day of a cash session and the cut it amends never change'); END;

      DROP TRIGGER sale_takes_the_day_of_its_session;
      CREATE TRIGGER sale_takes_the_day_of_its_session BEFORE INSERT ON sale
      WHEN ((SELECT business_day FROM cash_session WHERE id = NEW.cash_session_id) IS NOT NULL
          AND NEW.business_day IS NOT (SELECT business_day FROM cash_session WHERE id = NEW.cash_session_id))
        OR (NEW.business_day IS NOT NULL
          AND NEW.business_day IS NOT (SELECT session_day FROM cash_session WHERE id = NEW.cash_session_id))
        OR (NEW.business_day IS NULL) <> (NEW.business_at IS NULL)
      BEGIN SELECT RAISE(ABORT, 'a sale captures the day of its cash session'); END;
    `,
  },
  {
    version: 26,
    name: 'create_catalog_equivalences',
    // Equivalent products across supplier catalogs (E1-63, ADR 0079). Every decision of the owner is a new row and none is
    // ever changed or deleted: an item joins or leaves a group, a pair is rejected so it is not proposed again, or a group
    // gets a name. An item is named by its supplier and its code, not by its row, because importing a list replaces the
    // rows; so the decisions are remembered on every future import. The current state is read from the last decision:
    // catalog_equivalence_member says which group each item is in now, and catalog_equivalence_name the name of each group.
    // catalog_synonym holds the words the owner adds to the dictionary of the matcher («alta velocidad» = hss).
    sql: `
      CREATE TABLE catalog_match_decision (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('join', 'leave', 'reject', 'name')),
        group_id TEXT,
        supplier_id TEXT,
        supplier_code TEXT COLLATE NOCASE,
        other_supplier_id TEXT,
        other_supplier_code TEXT COLLATE NOCASE,
        name TEXT CHECK (name IS NULL OR length(trim(name)) BETWEEN 1 AND 80),
        origin TEXT NOT NULL CHECK (origin IN ('rules', 'ai', 'manual')),
        score INTEGER CHECK (score IS NULL OR score BETWEEN 0 AND 100),
        reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),
        decided_by TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        CHECK (kind NOT IN ('join', 'leave') OR (group_id IS NOT NULL AND supplier_id IS NOT NULL AND supplier_code IS NOT NULL)),
        CHECK (kind <> 'reject' OR (supplier_id IS NOT NULL AND supplier_code IS NOT NULL AND other_supplier_id IS NOT NULL AND other_supplier_code IS NOT NULL)),
        CHECK (kind <> 'name' OR (group_id IS NOT NULL AND name IS NOT NULL))
      ) STRICT;

      CREATE INDEX catalog_match_decision_by_item ON catalog_match_decision (tenant_id, supplier_id, supplier_code, kind);
      CREATE INDEX catalog_match_decision_by_group ON catalog_match_decision (tenant_id, group_id, kind);

      CREATE TRIGGER catalog_match_decision_never_changes BEFORE UPDATE ON catalog_match_decision
      BEGIN SELECT RAISE(ABORT, 'a decision about equivalent products never changes: add a new one'); END;

      CREATE TRIGGER catalog_match_decision_never_deleted BEFORE DELETE ON catalog_match_decision
      BEGIN SELECT RAISE(ABORT, 'a decision about equivalent products is never deleted: add a new one'); END;

      CREATE VIEW catalog_equivalence_member AS
        SELECT decision.tenant_id, decision.group_id, decision.supplier_id, decision.supplier_code
        FROM catalog_match_decision AS decision
        WHERE decision.kind = 'join'
          AND decision.seq = (
            SELECT max(later.seq) FROM catalog_match_decision AS later
            WHERE later.tenant_id = decision.tenant_id AND later.supplier_id = decision.supplier_id
              AND later.supplier_code = decision.supplier_code AND later.kind IN ('join', 'leave')
          );

      CREATE VIEW catalog_equivalence_name AS
        SELECT decision.tenant_id, decision.group_id, decision.name
        FROM catalog_match_decision AS decision
        WHERE decision.kind = 'name'
          AND decision.seq = (
            SELECT max(later.seq) FROM catalog_match_decision AS later
            WHERE later.tenant_id = decision.tenant_id AND later.group_id = decision.group_id AND later.kind = 'name'
          );

      CREATE TABLE catalog_synonym (
        tenant_id TEXT NOT NULL,
        term TEXT NOT NULL CHECK (length(trim(term)) BETWEEN 1 AND 60),
        canonical TEXT NOT NULL CHECK (length(trim(canonical)) BETWEEN 1 AND 60),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, term)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 27,
    name: 'release_codes_of_given_up_products',
    // A product that is given up frees its barcodes, so a new product can use them (E1-62, ADR 0084). They move to an
    // append-only history that still tells which products ever had a code, for the search of old sales and to reactivate.
    // A code may be released, restored and released again, so the moment is part of the key. Who and when gave the product
    // up lives on the product while it stays given up; the products given up before this migration take it from the audit log.
    sql: `
      CREATE TABLE product_code_history (
        tenant_id TEXT NOT NULL,
        code TEXT NOT NULL,
        product_id TEXT NOT NULL,
        released_at TEXT NOT NULL,
        released_by TEXT NOT NULL,
        restored_at TEXT,
        restored_by TEXT,
        CHECK ((restored_at IS NULL) = (restored_by IS NULL)),
        PRIMARY KEY (tenant_id, code, released_at, product_id)
      ) STRICT, WITHOUT ROWID;

      CREATE INDEX product_code_history_by_product ON product_code_history (tenant_id, product_id);

      CREATE TRIGGER product_code_history_keeps_its_facts
      BEFORE UPDATE OF tenant_id, code, product_id, released_at, released_by ON product_code_history
      BEGIN SELECT RAISE(ABORT, 'a released code never changes what it says'); END;

      CREATE TRIGGER product_code_history_is_restored_once BEFORE UPDATE OF restored_at, restored_by ON product_code_history
      WHEN OLD.restored_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a released code is restored only once'); END;

      CREATE TRIGGER product_code_history_is_never_deleted BEFORE DELETE ON product_code_history
      BEGIN SELECT RAISE(ABORT, 'the history of the codes is never deleted'); END;

      ALTER TABLE product ADD COLUMN given_up_at TEXT;
      ALTER TABLE product ADD COLUMN given_up_by TEXT;

      UPDATE product SET
        given_up_at = (
          SELECT occurred_at FROM audit_log
          WHERE audit_log.tenant_id = product.tenant_id AND entity = 'product' AND entity_id = product.id
            AND ((action = 'product.update' AND detail LIKE '%state active -> inactive%') OR (action = 'product.create' AND detail LIKE '%, inactive; approved by %'))
          ORDER BY occurred_at DESC LIMIT 1
        ),
        given_up_by = (
          SELECT user_id FROM audit_log
          WHERE audit_log.tenant_id = product.tenant_id AND entity = 'product' AND entity_id = product.id
            AND ((action = 'product.update' AND detail LIKE '%state active -> inactive%') OR (action = 'product.create' AND detail LIKE '%, inactive; approved by %'))
          ORDER BY occurred_at DESC LIMIT 1
        )
      WHERE is_active = 0;

      INSERT INTO product_code_history (tenant_id, code, product_id, released_at, released_by)
      SELECT barcode.tenant_id, barcode.code, barcode.product_id,
        coalesce(product.given_up_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), coalesce(product.given_up_by, 'migration')
      FROM product_barcode AS barcode JOIN product ON product.id = barcode.product_id AND product.tenant_id = barcode.tenant_id
      WHERE product.is_active = 0;

      DELETE FROM product_barcode
      WHERE product_id IN (SELECT id FROM product WHERE is_active = 0 AND product.tenant_id = product_barcode.tenant_id);
    `,
  },
  {
    version: 28,
    name: 'record_the_vat_basis_of_price_lists',
    // Each item of a price list remembers whether its list was written with VAT or before it (E1-65, ADR 0087), so the
    // comparator shows every cost with and without VAT at the rate of the product it is tied to instead of assuming 16 %.
    // list_cost_e6 keeps meaning what E1-51 stored: the cost before VAT, taking out 16 % when the list included it. The
    // lists imported before this migration take the choice the owner made for that supplier at import.
    sql: `
      ALTER TABLE supplier_catalog_item ADD COLUMN costs_include_vat INTEGER NOT NULL DEFAULT 0 CHECK (costs_include_vat IN (0, 1));

      UPDATE supplier_catalog_item SET costs_include_vat = coalesce((
        SELECT settings.costs_include_vat FROM supplier_price_list_settings AS settings
        WHERE settings.tenant_id = supplier_catalog_item.tenant_id AND settings.supplier_id = supplier_catalog_item.supplier_id
      ), 0);
    `,
  },
  {
    version: 29,
    name: 'find_price_list_items_by_code',
    // A new product whose code is in a supplier's list is offered the link to that item (E1-66, ADR 0088). The barcode of a
    // list was only read to link at import time; now it is kept, and both codes are looked up across every supplier.
    sql: `
      ALTER TABLE supplier_catalog_item ADD COLUMN barcode TEXT CHECK (barcode IS NULL OR length(trim(barcode)) BETWEEN 1 AND 64);

      CREATE INDEX supplier_catalog_item_by_code ON supplier_catalog_item (tenant_id, supplier_code);
      CREATE INDEX supplier_catalog_item_by_barcode ON supplier_catalog_item (tenant_id, barcode) WHERE barcode IS NOT NULL;
    `,
  },
  {
    version: 30,
    name: 'add_supplier_terms_and_reorder_points',
    // What the owner needs to plan purchases (F2-11, F2-12, ADR 0089). A supplier says how many days of credit it gives (0 is
    // cash on delivery) and how many days its deliveries take, when known. A product may have a reorder point between its
    // minimum and its maximum: at or below it an order is suggested, and at or below the minimum it is urgent. Without one, the
    // minimum is the reorder point, which is how every level written before this migration keeps working.
    sql: `
      ALTER TABLE supplier ADD COLUMN payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365);
      ALTER TABLE supplier ADD COLUMN lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365);
      ALTER TABLE product_reorder_level ADD COLUMN reorder_point_milli INTEGER CHECK (reorder_point_milli IS NULL OR reorder_point_milli > 0);
    `,
  },
  {
    version: 31,
    name: 'create_purchase_receipts',
    // Receiving goods against a sent order (F2-13, ADR 0090). A receipt is a document of only adding: what arrived of each
    // line of the order, at what real cost before VAT, with the folio of the invoice or delivery note. Each line posts a
    // `purchase` movement with its cost, so the stock and the average cost follow the ledger. Several receipts can go against
    // one order, which is how a partial delivery is recorded; what is still missing is calculated, never stored.
    sql: `
      DROP TRIGGER stock_movement_has_known_type;
      CREATE TRIGGER stock_movement_has_known_type BEFORE INSERT ON stock_movement
      WHEN NEW.type NOT IN ('opening_balance', 'sale', 'return', 'adjustment', 'waste', 'purchase')
      BEGIN SELECT RAISE(ABORT, 'unknown stock movement type'); END;

      CREATE TABLE purchase_receipt (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio INTEGER NOT NULL CHECK (folio >= 1),
        order_id TEXT NOT NULL REFERENCES purchase_order (id),
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        supplier_name TEXT NOT NULL CHECK (length(trim(supplier_name)) > 0),
        document_folio TEXT CHECK (document_folio IS NULL OR length(trim(document_folio)) BETWEEN 1 AND 40),
        document_subtotal_cents INTEGER CHECK (document_subtotal_cents IS NULL OR document_subtotal_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        received_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (tenant_id, folio)
      ) STRICT;

      CREATE INDEX purchase_receipt_by_order ON purchase_receipt (tenant_id, order_id);

      CREATE TABLE purchase_receipt_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL REFERENCES purchase_receipt (id),
        order_line_number INTEGER NOT NULL CHECK (order_line_number >= 1),
        product_id TEXT NOT NULL,
        description TEXT NOT NULL CHECK (length(trim(description)) > 0),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit_cost_e6 INTEGER NOT NULL CHECK (unit_cost_e6 >= 0),
        line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
        UNIQUE (receipt_id, order_line_number)
      ) STRICT;

      CREATE TRIGGER purchase_receipt_never_changes BEFORE UPDATE ON purchase_receipt
      BEGIN SELECT RAISE(ABORT, 'a purchase receipt never changes'); END;
      CREATE TRIGGER purchase_receipt_is_never_deleted BEFORE DELETE ON purchase_receipt
      BEGIN SELECT RAISE(ABORT, 'a purchase receipt is never deleted'); END;
      CREATE TRIGGER purchase_receipt_line_never_changes BEFORE UPDATE ON purchase_receipt_line
      BEGIN SELECT RAISE(ABORT, 'a purchase receipt never changes'); END;
      CREATE TRIGGER purchase_receipt_line_is_never_deleted BEFORE DELETE ON purchase_receipt_line
      BEGIN SELECT RAISE(ABORT, 'a purchase receipt is never deleted'); END;
    `,
  },
  {
    version: 32,
    name: 'create_customers',
    // F2-04 and F2-05 (ADR 0092): the customers of the business, created at the counter even without internet. A customer
    // holds personal data (LFPDPPP): nothing is kept without the accepted privacy notice, and a customer is never deleted,
    // only given up or, when the person asks, erased (every personal field emptied). The copy with the highest revision
    // wins between the register and the core. A sale and a quote may name the customer they were for.
    sql: `
      CREATE TABLE customer (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (name = trim(name) AND length(name) BETWEEN 1 AND 120),
        search_text TEXT NOT NULL,
        phone TEXT CHECK (phone IS NULL OR (length(phone) BETWEEN 7 AND 16 AND phone NOT GLOB '*[^0-9+]*')),
        email TEXT CHECK (email IS NULL OR (length(email) BETWEEN 3 AND 254 AND email LIKE '%_@_%')),
        rfc TEXT CHECK (rfc IS NULL OR length(rfc) BETWEEN 12 AND 13),
        legal_name TEXT CHECK (legal_name IS NULL OR length(trim(legal_name)) BETWEEN 1 AND 254),
        tax_regime TEXT CHECK (tax_regime IS NULL OR tax_regime GLOB '[0-9][0-9][0-9]'),
        postal_code TEXT CHECK (postal_code IS NULL OR postal_code GLOB '[0-9][0-9][0-9][0-9][0-9]'),
        cfdi_use TEXT CHECK (cfdi_use IS NULL OR length(cfdi_use) BETWEEN 3 AND 4),
        notes TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 500),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        erased_at TEXT,
        privacy_notice_version INTEGER NOT NULL CHECK (privacy_notice_version >= 1),
        privacy_accepted_at TEXT NOT NULL,
        privacy_recorded_by TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK ((rfc IS NULL) = (legal_name IS NULL) AND (rfc IS NULL) = (tax_regime IS NULL)
          AND (rfc IS NULL) = (postal_code IS NULL) AND (rfc IS NULL) = (cfdi_use IS NULL)),
        CHECK (erased_at IS NULL OR (phone IS NULL AND email IS NULL AND rfc IS NULL AND notes IS NULL AND is_active = 0))
      ) STRICT;

      CREATE INDEX customer_by_search ON customer (tenant_id, search_text);
      CREATE INDEX customer_by_phone ON customer (tenant_id, phone) WHERE phone IS NOT NULL;

      CREATE TRIGGER customer_stays_erased BEFORE UPDATE ON customer
      WHEN OLD.erased_at IS NOT NULL AND (NEW.erased_at IS NOT OLD.erased_at OR NEW.name IS NOT OLD.name
        OR NEW.phone IS NOT NULL OR NEW.email IS NOT NULL OR NEW.rfc IS NOT NULL OR NEW.notes IS NOT NULL OR NEW.is_active = 1)
      BEGIN SELECT RAISE(ABORT, 'an erased customer is never changed back'); END;

      CREATE TRIGGER customer_is_never_deleted BEFORE DELETE ON customer
      BEGIN SELECT RAISE(ABORT, 'a customer is given up or erased, never deleted'); END;

      ALTER TABLE sale ADD COLUMN customer_id TEXT;
      CREATE INDEX sale_by_customer ON sale (tenant_id, customer_id) WHERE customer_id IS NOT NULL;

      CREATE TRIGGER sale_keeps_its_customer BEFORE UPDATE OF customer_id ON sale
      WHEN NEW.customer_id IS NOT OLD.customer_id
      BEGIN SELECT RAISE(ABORT, 'the customer of a sale never changes'); END;

      ALTER TABLE quote ADD COLUMN customer_id TEXT;
      CREATE INDEX quote_by_customer ON quote (tenant_id, customer_id) WHERE customer_id IS NOT NULL;
    `,
  },
  {
    version: 33,
    name: 'create_supplier_payables_and_payments',
    // What is owed to the suppliers (F2-14, ADR 0094). Each receipt opens one payable for what the goods cost with VAT, due
    // the days of credit the supplier had when the goods arrived; those days are copied, so changing the terms later does
    // not move what is already owed. A payment goes against one payable and never above its balance. Cash leaves the drawer
    // with a cash movement written in the same transaction, so the cut counts it; a transfer does not touch the drawer.
    // Neither is ever edited or deleted. The receipts recorded before this migration open their payables here.
    sql: `
      CREATE TABLE supplier_payable (
        receipt_id TEXT PRIMARY KEY REFERENCES purchase_receipt (id),
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        received_day TEXT NOT NULL CHECK (received_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        due_day TEXT NOT NULL CHECK (due_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND due_day >= received_day),
        opened_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX supplier_payable_by_supplier ON supplier_payable (tenant_id, supplier_id);

      CREATE TABLE supplier_payment (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL REFERENCES supplier_payable (receipt_id),
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        method TEXT NOT NULL CHECK (method IN ('cash', 'transfer')),
        reference TEXT CHECK (reference IS NULL OR length(trim(reference)) BETWEEN 1 AND 60),
        cash_movement_id TEXT REFERENCES cash_movement (id),
        paid_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        paid_at TEXT NOT NULL,
        CHECK ((method = 'cash') = (cash_movement_id IS NOT NULL))
      ) STRICT;

      CREATE INDEX supplier_payment_by_receipt ON supplier_payment (tenant_id, receipt_id);

      CREATE TRIGGER supplier_payment_never_exceeds_the_payable BEFORE INSERT ON supplier_payment
      WHEN NEW.amount_cents + (SELECT coalesce(sum(amount_cents), 0) FROM supplier_payment WHERE receipt_id = NEW.receipt_id)
        > (SELECT amount_cents FROM supplier_payable WHERE receipt_id = NEW.receipt_id)
      BEGIN SELECT RAISE(ABORT, 'a payment never goes above what is owed'); END;

      CREATE TRIGGER supplier_payable_never_changes BEFORE UPDATE ON supplier_payable
      BEGIN SELECT RAISE(ABORT, 'what is owed never changes: a payment lowers it'); END;
      CREATE TRIGGER supplier_payable_is_never_deleted BEFORE DELETE ON supplier_payable
      BEGIN SELECT RAISE(ABORT, 'what is owed is never deleted'); END;
      CREATE TRIGGER supplier_payment_never_changes BEFORE UPDATE ON supplier_payment
      BEGIN SELECT RAISE(ABORT, 'a payment never changes'); END;
      CREATE TRIGGER supplier_payment_is_never_deleted BEFORE DELETE ON supplier_payment
      BEGIN SELECT RAISE(ABORT, 'a payment is never deleted'); END;

      INSERT INTO supplier_payable (receipt_id, tenant_id, supplier_id, amount_cents, received_day, due_day, opened_at)
      SELECT receipt.id, receipt.tenant_id, receipt.supplier_id,
        (SELECT coalesce(sum((line.line_total_cents * (10000 + product.tax_rate_bp) * 2 + 10000) / 20000), 0)
         FROM purchase_receipt_line AS line JOIN product ON product.id = line.product_id WHERE line.receipt_id = receipt.id),
        date(receipt.received_at, 'localtime'),
        date(receipt.received_at, 'localtime', '+' || supplier.payment_terms_days || ' days'),
        receipt.received_at
      FROM purchase_receipt AS receipt JOIN supplier ON supplier.id = receipt.supplier_id;
    `,
  },
  {
    version: 34,
    name: 'create_cycle_counts',
    // Cycle counts (F2-16, ADR 0096). A count keeps the stock of each product when it started, so the difference is against
    // that moment; the count is blind, so the screen never shows it. What was counted can be typed again until the count is
    // closed; then nothing of it changes. Approving posts the differences as adjustments of the ledger.
    sql: `
      CREATE TABLE cycle_count (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio INTEGER NOT NULL CHECK (folio >= 1),
        selection TEXT NOT NULL CHECK (selection IN ('search', 'abc', 'random', 'low_stock')),
        criteria TEXT CHECK (criteria IS NULL OR length(criteria) BETWEEN 1 AND 100),
        started_by TEXT NOT NULL,
        started_at TEXT NOT NULL,
        UNIQUE (tenant_id, folio)
      ) STRICT;

      CREATE TABLE cycle_count_line (
        count_id TEXT NOT NULL REFERENCES cycle_count (id),
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        product_id TEXT NOT NULL REFERENCES product (id),
        expected_milli INTEGER NOT NULL,
        counted_milli INTEGER CHECK (counted_milli IS NULL OR counted_milli >= 0),
        counted_at TEXT,
        PRIMARY KEY (count_id, line_number),
        UNIQUE (count_id, product_id)
      ) STRICT;

      CREATE TABLE cycle_count_close (
        count_id TEXT PRIMARY KEY REFERENCES cycle_count (id),
        tenant_id TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('approved', 'discarded')),
        adjusted_lines INTEGER NOT NULL CHECK (adjusted_lines >= 0),
        closed_by TEXT NOT NULL,
        authorized_by TEXT,
        closed_at TEXT NOT NULL
      ) STRICT;

      CREATE TRIGGER cycle_count_never_changes BEFORE UPDATE ON cycle_count
      BEGIN SELECT RAISE(ABORT, 'a cycle count never changes'); END;
      CREATE TRIGGER cycle_count_is_never_deleted BEFORE DELETE ON cycle_count
      BEGIN SELECT RAISE(ABORT, 'a cycle count is never deleted'); END;
      CREATE TRIGGER cycle_count_line_keeps_what_it_expected BEFORE UPDATE OF count_id, line_number, product_id, expected_milli ON cycle_count_line
      BEGIN SELECT RAISE(ABORT, 'a counted line keeps its product and the stock it started with'); END;
      CREATE TRIGGER cycle_count_line_is_counted_while_open BEFORE UPDATE OF counted_milli, counted_at ON cycle_count_line
      WHEN EXISTS (SELECT 1 FROM cycle_count_close WHERE count_id = OLD.count_id)
      BEGIN SELECT RAISE(ABORT, 'a closed cycle count never changes'); END;
      CREATE TRIGGER cycle_count_line_is_never_deleted BEFORE DELETE ON cycle_count_line
      BEGIN SELECT RAISE(ABORT, 'a cycle count is never deleted'); END;
      CREATE TRIGGER cycle_count_close_never_changes BEFORE UPDATE ON cycle_count_close
      BEGIN SELECT RAISE(ABORT, 'a closed cycle count never changes'); END;
      CREATE TRIGGER cycle_count_close_is_never_deleted BEFORE DELETE ON cycle_count_close
      BEGIN SELECT RAISE(ABORT, 'a closed cycle count never changes'); END;
    `,
  },
  {
    version: 35,
    name: 'create_customer_accounts_and_layaways',
    // F2-08, F2-09 and F2-10 (ADR 0097). What a customer owes is never stored: it is the sum of the append-only ledger
    // `account_entry`, which also holds the entries other registers wrote and the core sent down. A sale part paid with
    // `account` writes its charge in the same transaction through a trigger, so one never exists without the other; a
    // refund to the account does the same. A layaway reserves goods apart from the stock ledger: the goods stay in the
    // store until the pickup, which is an ordinary sale paid with `layaway`.
    sql: `
      ALTER TABLE customer ADD COLUMN credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0);

      DROP TRIGGER payment_has_known_method;
      CREATE TRIGGER payment_has_known_method BEFORE INSERT ON payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      DROP TRIGGER refund_payment_has_known_method;
      CREATE TRIGGER refund_payment_has_known_method BEFORE INSERT ON refund_payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual', 'account')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      CREATE TABLE account_entry (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('charge', 'payment', 'refund')),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        occurred_at TEXT NOT NULL,
        sale_id TEXT,
        method TEXT CHECK (method IS NULL OR method IN ('cash', 'transfer', 'card_manual')),
        reference TEXT CHECK (reference IS NULL OR length(reference) BETWEEN 1 AND 100),
        cash_session_id TEXT,
        recorded_by TEXT,
        CHECK ((kind = 'payment') = (method IS NOT NULL)),
        CHECK (kind = 'payment' OR sale_id IS NOT NULL),
        CHECK (method IS NULL OR method = 'cash' OR reference IS NOT NULL)
      ) STRICT;

      CREATE INDEX account_entry_by_customer ON account_entry (tenant_id, customer_id, occurred_at, id);
      CREATE INDEX account_entry_by_session ON account_entry (tenant_id, cash_session_id) WHERE cash_session_id IS NOT NULL;

      CREATE TRIGGER account_entry_never_changes BEFORE UPDATE ON account_entry
      BEGIN SELECT RAISE(ABORT, 'an account entry never changes'); END;
      CREATE TRIGGER account_entry_is_never_deleted BEFORE DELETE ON account_entry
      BEGIN SELECT RAISE(ABORT, 'an account entry is never deleted'); END;

      CREATE TRIGGER account_sale_needs_customer BEFORE INSERT ON payment
      WHEN NEW.method = 'account' AND (SELECT customer_id FROM sale WHERE id = NEW.sale_id) IS NULL
      BEGIN SELECT RAISE(ABORT, 'a sale on credit needs its customer'); END;

      CREATE TRIGGER account_sale_charges_the_account AFTER INSERT ON payment
      WHEN NEW.method = 'account'
      BEGIN
        INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, sale_id)
        SELECT NEW.id, NEW.tenant_id, s.customer_id, 'charge', NEW.amount_cents, NEW.recorded_at, NEW.sale_id
        FROM sale s WHERE s.id = NEW.sale_id;
      END;

      CREATE TRIGGER account_refund_needs_customer BEFORE INSERT ON refund_payment
      WHEN NEW.method = 'account'
        AND (SELECT s.customer_id FROM sale_return r JOIN sale s ON s.id = r.sale_id WHERE r.id = NEW.return_id) IS NULL
      BEGIN SELECT RAISE(ABORT, 'a refund to an account needs the customer of the sale'); END;

      CREATE TRIGGER account_refund_lowers_the_account AFTER INSERT ON refund_payment
      WHEN NEW.method = 'account'
      BEGIN
        INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, sale_id)
        SELECT NEW.id, NEW.tenant_id, s.customer_id, 'refund', NEW.amount_cents, r.occurred_at, r.sale_id
        FROM sale_return r JOIN sale s ON s.id = r.sale_id WHERE r.id = NEW.return_id;
      END;

      CREATE TABLE layaway (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio INTEGER NOT NULL CHECK (folio >= 1),
        customer_id TEXT NOT NULL REFERENCES customer (id),
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        expires_on TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        CHECK (subtotal_cents + tax_cents = total_cents),
        UNIQUE (tenant_id, folio)
      ) STRICT;

      CREATE INDEX layaway_by_customer ON layaway (tenant_id, customer_id);

      CREATE TABLE layaway_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        layaway_id TEXT NOT NULL REFERENCES layaway (id),
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 >= 0),
        tax_factor TEXT NOT NULL,
        tax_rate_bp INTEGER,
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        UNIQUE (layaway_id, line_number)
      ) STRICT;

      CREATE INDEX layaway_line_by_product ON layaway_line (tenant_id, product_id);

      CREATE TABLE layaway_payment (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        layaway_id TEXT NOT NULL REFERENCES layaway (id),
        kind TEXT NOT NULL CHECK (kind IN ('payment', 'refund')),
        method TEXT NOT NULL CHECK (method IN ('cash', 'transfer', 'card_manual')),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reference TEXT CHECK (reference IS NULL OR length(reference) BETWEEN 1 AND 100),
        cash_session_id TEXT NOT NULL,
        recorded_by TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        CHECK (method = 'cash' OR reference IS NOT NULL)
      ) STRICT;

      CREATE INDEX layaway_payment_by_layaway ON layaway_payment (layaway_id);
      CREATE INDEX layaway_payment_by_session ON layaway_payment (tenant_id, cash_session_id);

      -- What happened to a layaway, oldest first: the last event is its state. Expired is computed, never stored.
      CREATE TABLE layaway_event (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        layaway_id TEXT NOT NULL REFERENCES layaway (id),
        status TEXT NOT NULL CHECK (status IN ('open', 'delivered', 'cancelled', 'extended')),
        sale_id TEXT,
        note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300),
        expires_on TEXT,
        retained_cents INTEGER CHECK (retained_cents IS NULL OR retained_cents >= 0),
        user_id TEXT NOT NULL,
        authorized_by TEXT,
        occurred_at TEXT NOT NULL,
        CHECK ((status = 'delivered') = (sale_id IS NOT NULL)),
        CHECK ((status = 'extended') = (expires_on IS NOT NULL))
      ) STRICT;

      CREATE INDEX layaway_event_by_layaway ON layaway_event (layaway_id, occurred_at, id);

      CREATE TRIGGER layaway_closed_stays_closed BEFORE INSERT ON layaway_event
      WHEN (SELECT status FROM layaway_event WHERE layaway_id = NEW.layaway_id AND status IN ('delivered', 'cancelled') LIMIT 1) IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a delivered or cancelled layaway never changes'); END;

      CREATE TRIGGER layaway_never_changes BEFORE UPDATE ON layaway
      BEGIN SELECT RAISE(ABORT, 'a layaway never changes'); END;
      CREATE TRIGGER layaway_is_never_deleted BEFORE DELETE ON layaway
      BEGIN SELECT RAISE(ABORT, 'a layaway is never deleted'); END;
      CREATE TRIGGER layaway_line_never_changes BEFORE UPDATE ON layaway_line
      BEGIN SELECT RAISE(ABORT, 'a layaway line never changes'); END;
      CREATE TRIGGER layaway_line_is_never_deleted BEFORE DELETE ON layaway_line
      BEGIN SELECT RAISE(ABORT, 'a layaway line is never deleted'); END;
      CREATE TRIGGER layaway_payment_never_changes BEFORE UPDATE ON layaway_payment
      BEGIN SELECT RAISE(ABORT, 'a layaway payment never changes'); END;
      CREATE TRIGGER layaway_payment_is_never_deleted BEFORE DELETE ON layaway_payment
      BEGIN SELECT RAISE(ABORT, 'a layaway payment is never deleted'); END;
      CREATE TRIGGER layaway_event_never_changes BEFORE UPDATE ON layaway_event
      BEGIN SELECT RAISE(ABORT, 'a layaway event never changes'); END;
      CREATE TRIGGER layaway_event_is_never_deleted BEFORE DELETE ON layaway_event
      BEGIN SELECT RAISE(ABORT, 'a layaway event is never deleted'); END;
    `,
  },
  {
    version: 36,
    name: 'create_tradesmen_club',
    // F2-06 (ADR 0101). Price lists and members are settings of this register; the points are an append-only ledger whose
    // balance is the sum of its points, never stored. A sale writes its earn and its redeem in the transaction that
    // completes it, a return writes its reverse and restore in its own, and an expiry is written once per lot when it is
    // found, so every register and the core add up the same movements. `points` is a payment part that moves no money:
    // it is paid with points (SAT forma de pago 05, monedero electrónico) and never counts in the cut.
    sql: `
      DROP TRIGGER payment_has_known_method;
      CREATE TRIGGER payment_has_known_method BEFORE INSERT ON payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway', 'points')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      DROP TRIGGER refund_payment_has_known_method;
      CREATE TRIGGER refund_payment_has_known_method BEFORE INSERT ON refund_payment
      WHEN NEW.method NOT IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'points')
      BEGIN SELECT RAISE(ABORT, 'unknown payment method'); END;

      CREATE TRIGGER points_sale_needs_customer BEFORE INSERT ON payment
      WHEN NEW.method = 'points' AND (SELECT customer_id FROM sale WHERE id = NEW.sale_id) IS NULL
      BEGIN SELECT RAISE(ABORT, 'a sale paid with points needs its customer'); END;

      CREATE TABLE club_settings (
        tenant_id TEXT PRIMARY KEY,
        points_enabled INTEGER NOT NULL CHECK (points_enabled IN (0, 1)),
        cents_per_point INTEGER NOT NULL CHECK (cents_per_point BETWEEN 100 AND 10000000),
        point_value_cents INTEGER NOT NULL CHECK (point_value_cents BETWEEN 1 AND 100000),
        expiry_months INTEGER NOT NULL CHECK (expiry_months BETWEEN 0 AND 60),
        margin_floor_bp INTEGER NOT NULL CHECK (margin_floor_bp BETWEEN 0 AND 9000),
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (point_value_cents <= cents_per_point)
      ) STRICT;

      CREATE TABLE price_list (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (name = trim(name) AND length(name) BETWEEN 1 AND 40),
        discount_bp INTEGER NOT NULL CHECK (discount_bp BETWEEN 0 AND 9000),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE UNIQUE INDEX price_list_name_is_unique ON price_list (tenant_id, lower(name));

      CREATE TABLE price_list_item (
        price_list_id TEXT NOT NULL REFERENCES price_list (id),
        product_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 > 0),
        PRIMARY KEY (price_list_id, product_id)
      ) STRICT;

      CREATE TABLE club_member (
        customer_id TEXT PRIMARY KEY REFERENCES customer (id),
        tenant_id TEXT NOT NULL,
        trade TEXT CHECK (trade IS NULL OR (trade = trim(trade) AND length(trade) BETWEEN 1 AND 40)),
        price_list_id TEXT REFERENCES price_list (id),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        joined_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE loyalty_entry (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('earn', 'reverse', 'redeem', 'restore', 'expire')),
        points INTEGER NOT NULL CHECK (points <> 0),
        occurred_at TEXT NOT NULL,
        expires_at TEXT,
        lot_id TEXT,
        sale_id TEXT,
        return_id TEXT,
        account_payment_id TEXT,
        value_cents INTEGER CHECK (value_cents IS NULL OR value_cents > 0),
        CHECK ((kind IN ('earn', 'restore')) = (points > 0)),
        CHECK (expires_at IS NULL OR kind IN ('earn', 'restore')),
        CHECK ((kind = 'expire') = (lot_id IS NOT NULL)),
        CHECK ((kind IN ('redeem', 'restore')) = (value_cents IS NOT NULL)),
        CHECK (kind <> 'earn' OR (sale_id IS NULL) <> (account_payment_id IS NULL)),
        CHECK (kind NOT IN ('reverse', 'redeem', 'restore') OR sale_id IS NOT NULL),
        CHECK (kind NOT IN ('reverse', 'restore') OR return_id IS NOT NULL)
      ) STRICT;

      CREATE INDEX loyalty_entry_by_customer ON loyalty_entry (tenant_id, customer_id, occurred_at, id);
      CREATE INDEX loyalty_entry_by_sale ON loyalty_entry (tenant_id, sale_id) WHERE sale_id IS NOT NULL;
      -- A lot expires once, a sale earns and redeems once, and a payment on account earns once, whichever register wrote it.
      CREATE UNIQUE INDEX loyalty_entry_expires_once ON loyalty_entry (tenant_id, lot_id) WHERE kind = 'expire';
      CREATE UNIQUE INDEX loyalty_entry_sale_earns_once ON loyalty_entry (tenant_id, sale_id) WHERE kind = 'earn' AND sale_id IS NOT NULL;
      CREATE UNIQUE INDEX loyalty_entry_sale_redeems_once ON loyalty_entry (tenant_id, sale_id) WHERE kind = 'redeem';
      CREATE UNIQUE INDEX loyalty_entry_payment_earns_once ON loyalty_entry (tenant_id, account_payment_id) WHERE account_payment_id IS NOT NULL;

      CREATE TRIGGER loyalty_entry_never_changes BEFORE UPDATE ON loyalty_entry
      BEGIN SELECT RAISE(ABORT, 'a loyalty entry never changes'); END;
      CREATE TRIGGER loyalty_entry_is_never_deleted BEFORE DELETE ON loyalty_entry
      BEGIN SELECT RAISE(ABORT, 'a loyalty entry is never deleted'); END;

      -- What a sale of a member was, so its ticket shows what the member saved and a return takes back the right points.
      CREATE TABLE club_sale (
        sale_id TEXT PRIMARY KEY REFERENCES sale (id),
        tenant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        price_list_name TEXT,
        regular_total_cents INTEGER NOT NULL CHECK (regular_total_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        eligible_cents INTEGER NOT NULL CHECK (eligible_cents >= 0),
        paid_now_cents INTEGER NOT NULL CHECK (paid_now_cents >= 0),
        cents_per_point INTEGER NOT NULL CHECK (cents_per_point > 0)
      ) STRICT;

      CREATE TABLE club_sale_line (
        sale_line_id TEXT PRIMARY KEY REFERENCES sale_line (id),
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        earns INTEGER NOT NULL CHECK (earns IN (0, 1))
      ) STRICT;

      CREATE INDEX club_sale_line_by_sale ON club_sale_line (sale_id);

      CREATE TRIGGER club_sale_never_changes BEFORE UPDATE ON club_sale
      BEGIN SELECT RAISE(ABORT, 'a club sale never changes'); END;
      CREATE TRIGGER club_sale_is_never_deleted BEFORE DELETE ON club_sale
      BEGIN SELECT RAISE(ABORT, 'a club sale is never deleted'); END;
      CREATE TRIGGER club_sale_line_never_changes BEFORE UPDATE ON club_sale_line
      BEGIN SELECT RAISE(ABORT, 'a club sale line never changes'); END;
      CREATE TRIGGER club_sale_line_is_never_deleted BEFORE DELETE ON club_sale_line
      BEGIN SELECT RAISE(ABORT, 'a club sale line is never deleted'); END;
    `,
  },
  {
    version: 37,
    name: 'create_order_review_answers',
    // E1-70 (ADR 0104). The order-day review remembers what was answered for each product on each day, so a review left
    // halfway resumes where it was, and which days were finished, so the register asks once per review day. It is working
    // state of this register: what it orders lives in the drafts of the purchase order, which are the documents.
    sql: `
      CREATE TABLE order_review_answer (
        tenant_id TEXT NOT NULL,
        review_day TEXT NOT NULL CHECK (review_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        product_id TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('order', 'skip')),
        supplier_id TEXT,
        quantity_milli INTEGER CHECK (quantity_milli IS NULL OR quantity_milli > 0),
        order_id TEXT,
        answered_by TEXT NOT NULL,
        answered_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, review_day, product_id),
        CHECK ((decision = 'order') = (supplier_id IS NOT NULL AND quantity_milli IS NOT NULL AND order_id IS NOT NULL))
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE order_review_day (
        tenant_id TEXT NOT NULL,
        review_day TEXT NOT NULL CHECK (review_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        finished_by TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, review_day)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 38,
    name: 'create_product_packaging',
    // E1-71 (ADR 0106). A packaging is a way to sell a product: a package of 100 screws, a box of 500. It holds a quantity
    // of the base unit and may have its own barcode and its own price for the whole package; without one, the package is
    // its units at the price of the product. A sale line of a package is still in the base unit, so the stock, the returns,
    // the cut and the sync see 100 pieces; the line only keeps the name and the size of the package to show it. Packagings
    // are settings of this register, like the price lists of the club (ADR 0101).
    sql: `
      CREATE TABLE product_packaging (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL REFERENCES product (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
        units_milli INTEGER NOT NULL CHECK (units_milli > 0),
        barcode TEXT CHECK (barcode IS NULL OR length(trim(barcode)) > 0),
        package_price_cents INTEGER CHECK (package_price_cents IS NULL OR package_price_cents > 0),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX product_packaging_by_product ON product_packaging (tenant_id, product_id);
      CREATE UNIQUE INDEX product_packaging_barcode ON product_packaging (tenant_id, barcode) WHERE barcode IS NOT NULL;

      ALTER TABLE sale_line ADD COLUMN packaging_name TEXT;
      ALTER TABLE sale_line ADD COLUMN packaging_units_milli INTEGER CHECK (packaging_units_milli IS NULL OR packaging_units_milli > 0);
    `,
  },
  {
    version: 39,
    name: 'create_sale_day_moves',
    // Moving a sale to another day (E1-74, ADR 0107). The sale row and every cut stay as they were: a move is a new row that
    // says which business day the sale counts on from now on, and the latest move of a sale wins. business_at is the moment
    // the reports read, its time of day kept on the new day, like a backdated capture. The money stays in the cash session
    // that charged it, so no cut changes.
    sql: `
      CREATE TABLE sale_day_move (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        from_day TEXT NOT NULL CHECK (from_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        to_day TEXT NOT NULL CHECK (to_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        business_at TEXT NOT NULL,
        moved_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
        occurred_at TEXT NOT NULL,
        CHECK (from_day <> to_day)
      ) STRICT;

      CREATE INDEX sale_day_move_by_sale ON sale_day_move (sale_id);

      CREATE TRIGGER sale_day_move_needs_a_completed_sale BEFORE INSERT ON sale_day_move
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'completed'
      BEGIN SELECT RAISE(ABORT, 'only a completed sale moves to another day'); END;
      CREATE TRIGGER sale_day_move_never_changes BEFORE UPDATE ON sale_day_move
      BEGIN SELECT RAISE(ABORT, 'a move of a sale never changes'); END;
      CREATE TRIGGER sale_day_move_is_never_deleted BEFORE DELETE ON sale_day_move
      BEGIN SELECT RAISE(ABORT, 'a move of a sale is never deleted'); END;

      -- The day each moved sale counts on now, kept by the trigger below so the reports read it with one key lookup. It is
      -- derived from the moves, never written by the code: the moves stay the record.
      CREATE TABLE sale_day_current (
        sale_id TEXT PRIMARY KEY,
        to_day TEXT NOT NULL,
        business_at TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE TRIGGER sale_day_move_sets_the_current_day AFTER INSERT ON sale_day_move
      BEGIN
        INSERT INTO sale_day_current (sale_id, to_day, business_at) VALUES (NEW.sale_id, NEW.to_day, NEW.business_at)
        ON CONFLICT (sale_id) DO UPDATE SET to_day = excluded.to_day, business_at = excluded.business_at;
      END;
    `,
  },
  {
    version: 40,
    name: 'remember_declined_catalog_links',
    // The pairs of a product and a supplier code the owner said «No vincular» to in the review of E1-79 (ADR 0113), so
    // they are not offered again. Keyed by the supplier code, not the item, because every import replaces the items. The
    // table starts empty: no migration links a product, since linking changes costs and the owner confirms it.
    sql: `
      CREATE TABLE supplier_catalog_link_dismissal (
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL REFERENCES product (id),
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        supplier_code TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(supplier_code)) BETWEEN 1 AND 64),
        dismissed_by TEXT NOT NULL,
        dismissed_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, product_id, supplier_id, supplier_code)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 41,
    name: 'create_cash_cut_revisions',
    // Correcting a cut, or voiding it and counting again (E1-78, ADR 0112). The cut and its session never change: each
    // revision is a new row with the new count, the count it replaces, who, who approved and why, and the latest one wins.
    // A redo keeps the bills and coins of its new count; a correction of the totals keeps none, because the old ones no
    // longer add up. What a cut expected never changes, since its session is closed. cash_cut_current is the cut as it
    // stands now, read by the list, the ticket and the reports; the rowid of a revision is the order it was written in.
    sql: `
      CREATE TABLE cash_cut_revision (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        cut_id TEXT NOT NULL REFERENCES cash_cut (id),
        kind TEXT NOT NULL CHECK (kind IN ('correction', 'redo')),
        counted_cash_cents INTEGER NOT NULL CHECK (counted_cash_cents >= 0),
        counted_card_cents INTEGER NOT NULL CHECK (counted_card_cents >= 0),
        counted_transfer_cents INTEGER NOT NULL CHECK (counted_transfer_cents >= 0),
        previous_cash_cents INTEGER NOT NULL,
        previous_card_cents INTEGER NOT NULL,
        previous_transfer_cents INTEGER NOT NULL,
        denominations TEXT,
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
        revised_by TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        revised_at TEXT NOT NULL,
        CHECK ((kind = 'redo') = (denominations IS NOT NULL))
      ) STRICT;

      CREATE INDEX cash_cut_revision_by_cut ON cash_cut_revision (cut_id);

      CREATE TRIGGER cash_cut_revision_never_changes BEFORE UPDATE ON cash_cut_revision
      BEGIN SELECT RAISE(ABORT, 'a revision of a cash cut never changes'); END;
      CREATE TRIGGER cash_cut_revision_is_never_deleted BEFORE DELETE ON cash_cut_revision
      BEGIN SELECT RAISE(ABORT, 'a revision of a cash cut is never deleted'); END;

      CREATE VIEW cash_cut_current AS
      SELECT c.id, c.tenant_id, c.session_id, c.cut_by, c.cut_at, c.expected_cash_cents, c.expected_card_cents,
             c.expected_transfer_cents, c.reason,
             coalesce(r.counted_cash_cents, c.counted_cash_cents) AS counted_cash_cents,
             coalesce(r.counted_card_cents, c.counted_card_cents) AS counted_card_cents,
             coalesce(r.counted_transfer_cents, c.counted_transfer_cents) AS counted_transfer_cents,
             CASE WHEN r.id IS NULL THEN c.denominations ELSE coalesce(r.denominations, '{}') END AS denominations,
             r.id AS revision_id, r.kind AS revision_kind, r.revised_at, r.revised_by, r.reason AS revision_reason
      FROM cash_cut c
      LEFT JOIN cash_cut_revision r ON r.rowid = (SELECT max(x.rowid) FROM cash_cut_revision x WHERE x.cut_id = c.id);
    `,
  },
  {
    version: 42,
    name: 'create_receiving_drafts',
    // Fast receiving (E1-77, ADR 0111). A draft is the work in progress of the receiving panel: what was scanned so far, at
    // what cost, and how far finishing it got. It is not a record of the business: it is deleted when it is finished or
    // discarded, and it never travels to the core. What stays is the receipt of F2-13. Only a new table: no row changes.
    sql: `
      CREATE TABLE receiving_draft (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL REFERENCES supplier (id),
        order_id TEXT REFERENCES purchase_order (id),
        content TEXT NOT NULL CHECK (json_valid(content)),
        progress TEXT NOT NULL CHECK (json_valid(progress)),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX receiving_draft_by_tenant ON receiving_draft (tenant_id, updated_at);
    `,
  },
  {
    version: 43,
    name: 'share_barcodes_between_packagings_of_one_product',
    // E1-85 (ADR 0128). A presentation may repeat its own product's barcode, or another presentation's of the same product:
    // nails by piece with 0002 and their kilo also 0002. Scanning it asks which one, the base unit first. A code still never
    // crosses products, which the old unique index said too broadly; the triggers say it exactly. No row changes, so a
    // register with packagings upgrades as it is.
    sql: `
      DROP INDEX product_packaging_barcode;
      CREATE INDEX product_packaging_by_barcode ON product_packaging (tenant_id, barcode) WHERE barcode IS NOT NULL;

      CREATE TRIGGER product_packaging_barcode_stays_in_its_product BEFORE INSERT ON product_packaging
      WHEN NEW.barcode IS NOT NULL AND (
        EXISTS (SELECT 1 FROM product_barcode WHERE tenant_id = NEW.tenant_id AND code = NEW.barcode AND product_id <> NEW.product_id)
        OR EXISTS (SELECT 1 FROM product_packaging WHERE tenant_id = NEW.tenant_id AND barcode = NEW.barcode AND product_id <> NEW.product_id)
      )
      BEGIN SELECT RAISE(ABORT, 'a barcode belongs to one product'); END;

      CREATE TRIGGER product_packaging_new_barcode_stays_in_its_product BEFORE UPDATE OF barcode, product_id ON product_packaging
      WHEN NEW.barcode IS NOT NULL AND (
        EXISTS (SELECT 1 FROM product_barcode WHERE tenant_id = NEW.tenant_id AND code = NEW.barcode AND product_id <> NEW.product_id)
        OR EXISTS (SELECT 1 FROM product_packaging WHERE tenant_id = NEW.tenant_id AND barcode = NEW.barcode AND product_id <> NEW.product_id AND id <> NEW.id)
      )
      BEGIN SELECT RAISE(ABORT, 'a barcode belongs to one product'); END;
    `,
  },
  {
    version: 44,
    name: 'add_card_payment_local_folio',
    // E1-83 (ADR 0126). Each card typed on the terminal gets a folio of this register when the sale is completed: four
    // characters of the business, two of the register and a counter of seven digits, such as TLAPC10000001. It is printed
    // on the ticket and sent to the core. Only a card has one, it is unique in the business, and payments written before
    // keep none: no row changes.
    sql: `
      ALTER TABLE payment ADD COLUMN local_folio TEXT CHECK (
        local_folio IS NULL OR (
          method = 'card_manual'
          AND length(local_folio) = 13
          AND local_folio GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
        )
      );
      CREATE UNIQUE INDEX payment_local_folio ON payment (tenant_id, local_folio) WHERE local_folio IS NOT NULL;
    `,
  },
  {
    version: 45,
    name: 'create_repair_orders',
    // F2-17 and F2-19 (ADR 0132). A device left at the workshop gets a folio of this register (TLAP-RC1-00001) and moves
    // through the states of its repair. The order, each change of state and each printed receipt only add rows: the state
    // of an order is the target of its last change, or 'received' while it has none. The folio is unique in the business
    // and its dashes keep it apart from the card folio of migration 44.
    sql: `
      CREATE TABLE repair_order (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        folio TEXT NOT NULL CHECK (
          length(folio) = 14
          AND folio GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]-R[A-Z0-9][A-Z0-9]-[0-9][0-9][0-9][0-9][0-9]'
        ),
        idempotency_key TEXT NOT NULL,
        customer_id TEXT,
        customer_name TEXT NOT NULL CHECK (length(trim(customer_name)) BETWEEN 1 AND 120),
        customer_phone TEXT NOT NULL CHECK (length(customer_phone) BETWEEN 10 AND 15 AND customer_phone NOT GLOB '*[^0-9]*'),
        device TEXT NOT NULL CHECK (length(trim(device)) BETWEEN 1 AND 120),
        serial_number TEXT CHECK (serial_number IS NULL OR length(trim(serial_number)) BETWEEN 1 AND 60),
        accessories TEXT CHECK (accessories IS NULL OR length(trim(accessories)) BETWEEN 1 AND 200),
        reported_fault TEXT NOT NULL CHECK (length(trim(reported_fault)) BETWEEN 1 AND 500),
        condition TEXT CHECK (condition IS NULL OR length(trim(condition)) BETWEEN 1 AND 500),
        estimate_cents INTEGER CHECK (estimate_cents IS NULL OR estimate_cents >= 0),
        deposit_cents INTEGER NOT NULL CHECK (deposit_cents >= 0),
        cash_movement_id TEXT,
        received_by TEXT NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (tenant_id, folio),
        UNIQUE (tenant_id, idempotency_key),
        CHECK ((deposit_cents > 0) = (cash_movement_id IS NOT NULL)),
        CHECK (estimate_cents IS NULL OR deposit_cents <= estimate_cents)
      ) STRICT;

      CREATE INDEX repair_order_by_received ON repair_order (tenant_id, received_at);

      CREATE TABLE repair_status_change (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES repair_order (id),
        step INTEGER NOT NULL CHECK (step >= 1),
        from_status TEXT NOT NULL CHECK (from_status IN ('received', 'diagnosing', 'quoted', 'in_repair', 'waiting_part', 'ready')),
        to_status TEXT NOT NULL CHECK (to_status IN ('diagnosing', 'quoted', 'in_repair', 'waiting_part', 'ready', 'delivered', 'returned', 'cancelled')),
        estimate_cents INTEGER CHECK (estimate_cents IS NULL OR estimate_cents >= 0),
        note TEXT CHECK (note IS NULL OR length(trim(note)) BETWEEN 1 AND 500),
        cash_movement_id TEXT,
        changed_by TEXT NOT NULL,
        authorized_by TEXT,
        changed_at TEXT NOT NULL,
        UNIQUE (order_id, step),
        CHECK ((to_status = 'quoted') = (estimate_cents IS NOT NULL)),
        CHECK (cash_movement_id IS NULL OR to_status = 'cancelled')
      ) STRICT;

      CREATE TABLE repair_print (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES repair_order (id),
        printed_by TEXT NOT NULL,
        printed_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX repair_print_by_order ON repair_print (order_id);

      CREATE TRIGGER repair_order_is_append_only_update BEFORE UPDATE ON repair_order
      BEGIN SELECT RAISE(ABORT, 'a repair order is never edited'); END;
      CREATE TRIGGER repair_order_is_append_only_delete BEFORE DELETE ON repair_order
      BEGIN SELECT RAISE(ABORT, 'a repair order is never removed'); END;
      CREATE TRIGGER repair_status_change_is_append_only_update BEFORE UPDATE ON repair_status_change
      BEGIN SELECT RAISE(ABORT, 'a change of a repair is never edited'); END;
      CREATE TRIGGER repair_status_change_is_append_only_delete BEFORE DELETE ON repair_status_change
      BEGIN SELECT RAISE(ABORT, 'a change of a repair is never removed'); END;
    `,
  },
  {
    version: 46,
    name: 'create_repair_parts_and_deliveries',
    // F2-22 and F2-23 (ADR 0135). A spare part put into a repaired device is a row of only adding, and it takes the stock
    // out through a `repair_part` movement of the ledger; a part put back is another row with a negative quantity. The
    // delivery keeps what was charged, the deposit already received and the warranty, and names the change of state to
    // `delivered` that it belongs to. The balance enters the drawer as a cash entry, like the deposit.
    sql: `
      DROP TRIGGER stock_movement_has_known_type;
      CREATE TRIGGER stock_movement_has_known_type BEFORE INSERT ON stock_movement
      WHEN NEW.type NOT IN ('opening_balance', 'sale', 'return', 'adjustment', 'waste', 'purchase', 'repair_part')
      BEGIN SELECT RAISE(ABORT, 'unknown stock movement type'); END;

      CREATE TABLE repair_part (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES repair_order (id),
        idempotency_key TEXT NOT NULL,
        product_id TEXT NOT NULL REFERENCES product (id),
        product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
        unit TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli <> 0),
        unit_price_e4 INTEGER NOT NULL CHECK (unit_price_e4 >= 0),
        used_by TEXT NOT NULL,
        used_at TEXT NOT NULL,
        UNIQUE (tenant_id, idempotency_key)
      ) STRICT;

      CREATE INDEX repair_part_by_order ON repair_part (order_id);

      CREATE TABLE repair_delivery (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL UNIQUE REFERENCES repair_order (id),
        change_id TEXT NOT NULL UNIQUE REFERENCES repair_status_change (id),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        deposit_cents INTEGER NOT NULL CHECK (deposit_cents >= 0),
        balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
        cash_movement_id TEXT,
        warranty_days INTEGER NOT NULL CHECK (warranty_days BETWEEN 0 AND 365),
        warranty_until TEXT CHECK (warranty_until IS NULL OR warranty_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        delivered_by TEXT NOT NULL,
        delivered_at TEXT NOT NULL,
        CHECK (balance_cents = total_cents - deposit_cents),
        CHECK ((balance_cents > 0) = (cash_movement_id IS NOT NULL)),
        CHECK ((warranty_days > 0) = (warranty_until IS NOT NULL))
      ) STRICT;

      -- Each copy says which receipt it was, so the first copy of the delivery is not marked as a reprint.
      ALTER TABLE repair_print ADD COLUMN receipt TEXT NOT NULL DEFAULT 'reception' CHECK (receipt IN ('reception', 'delivery'));

      CREATE TRIGGER repair_part_is_append_only_update BEFORE UPDATE ON repair_part
      BEGIN SELECT RAISE(ABORT, 'a spare part of a repair is never edited'); END;
      CREATE TRIGGER repair_part_is_append_only_delete BEFORE DELETE ON repair_part
      BEGIN SELECT RAISE(ABORT, 'a spare part of a repair is never removed'); END;
      CREATE TRIGGER repair_delivery_is_append_only_update BEFORE UPDATE ON repair_delivery
      BEGIN SELECT RAISE(ABORT, 'a delivery of a repair is never edited'); END;
      CREATE TRIGGER repair_delivery_is_append_only_delete BEFORE DELETE ON repair_delivery
      BEGIN SELECT RAISE(ABORT, 'a delivery of a repair is never removed'); END;
    `,
  },
  {
    version: 47,
    name: 'add_repair_payments_and_warranty_claims',
    // F2-23b and F2-25 (ADR 0138). The balance of a delivery is paid in cash, by card or by transfer, one row per way of
    // paying; only cash brings a cash movement, so the delivery keeps a movement only when it has a balance, instead of
    // always with one. SQLite can not drop a CHECK, so the delivery table is built again with its rows: nothing points to
    // it yet, and dropping a table fires none of its triggers. A warranty claim is a new order that names the delivered one.
    sql: `
      CREATE TABLE repair_delivery_rebuilt (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL UNIQUE REFERENCES repair_order (id),
        change_id TEXT NOT NULL UNIQUE REFERENCES repair_status_change (id),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        deposit_cents INTEGER NOT NULL CHECK (deposit_cents >= 0),
        balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
        cash_movement_id TEXT,
        warranty_days INTEGER NOT NULL CHECK (warranty_days BETWEEN 0 AND 365),
        warranty_until TEXT CHECK (warranty_until IS NULL OR warranty_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        delivered_by TEXT NOT NULL,
        delivered_at TEXT NOT NULL,
        CHECK (balance_cents = total_cents - deposit_cents),
        CHECK (cash_movement_id IS NULL OR balance_cents > 0),
        CHECK ((warranty_days > 0) = (warranty_until IS NOT NULL))
      ) STRICT;
      INSERT INTO repair_delivery_rebuilt (id, tenant_id, order_id, change_id, total_cents, deposit_cents, balance_cents, cash_movement_id,
        warranty_days, warranty_until, delivered_by, delivered_at)
      SELECT id, tenant_id, order_id, change_id, total_cents, deposit_cents, balance_cents, cash_movement_id, warranty_days, warranty_until,
        delivered_by, delivered_at
      FROM repair_delivery;
      DROP TABLE repair_delivery;
      ALTER TABLE repair_delivery_rebuilt RENAME TO repair_delivery;
      CREATE TRIGGER repair_delivery_is_append_only_update BEFORE UPDATE ON repair_delivery
      BEGIN SELECT RAISE(ABORT, 'a delivery of a repair is never edited'); END;
      CREATE TRIGGER repair_delivery_is_append_only_delete BEFORE DELETE ON repair_delivery
      BEGIN SELECT RAISE(ABORT, 'a delivery of a repair is never removed'); END;

      CREATE TABLE repair_payment (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        delivery_id TEXT NOT NULL REFERENCES repair_delivery (id),
        cash_session_id TEXT NOT NULL REFERENCES cash_session (id),
        method TEXT NOT NULL CHECK (method IN ('cash', 'card_manual', 'transfer')),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reference TEXT,
        local_folio TEXT CHECK (
          local_folio IS NULL OR (
            length(local_folio) = 13
            AND local_folio GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
          )
        ),
        cash_movement_id TEXT,
        recorded_at TEXT NOT NULL,
        CHECK ((method = 'cash') = (cash_movement_id IS NOT NULL)),
        CHECK ((method = 'card_manual') = (local_folio IS NOT NULL)),
        CHECK ((method = 'cash') = (reference IS NULL))
      ) STRICT;

      CREATE INDEX repair_payment_by_delivery ON repair_payment (delivery_id);
      CREATE INDEX repair_payment_by_session ON repair_payment (cash_session_id);
      -- The card folios of the deliveries come from the same counter as the ones of the sales (ADR 0126).
      CREATE UNIQUE INDEX repair_payment_local_folio ON repair_payment (tenant_id, local_folio) WHERE local_folio IS NOT NULL;

      CREATE TRIGGER repair_payment_is_append_only_update BEFORE UPDATE ON repair_payment
      BEGIN SELECT RAISE(ABORT, 'a payment of a repair is never edited'); END;
      CREATE TRIGGER repair_payment_is_append_only_delete BEFORE DELETE ON repair_payment
      BEGIN SELECT RAISE(ABORT, 'a payment of a repair is never removed'); END;

      ALTER TABLE repair_order ADD COLUMN warranty_of_order_id TEXT REFERENCES repair_order (id);
      ALTER TABLE repair_order ADD COLUMN warranty_authorized_by TEXT;
      CREATE INDEX repair_order_by_warranty_of ON repair_order (warranty_of_order_id) WHERE warranty_of_order_id IS NOT NULL;
    `,
  },
  {
    version: 48,
    name: 'create_promotion_rules',
    // F3-10 and F3-11 (ADR 0141). The promotion rules of the business, as the core relays them. The definition is kept as
    // it arrived, because a rule of a later version must be stored and skipped, not refused: the evaluator decides which
    // ones it can use. A rule from the core wins only with a newer revision, and a deleted one leaves no row.
    sql: `
      CREATE TABLE promotion_rule (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        definition TEXT NOT NULL CHECK (json_valid(definition) AND json_type(definition) = 'object'),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX promotion_rule_by_tenant ON promotion_rule (tenant_id);
    `,
  },
  {
    version: 49,
    name: 'record_sale_line_promotions',
    // F3-14 (ADR 0144). What the promotions did to each line: its amount before them, on the line, and each rule it got,
    // with the revision and name the register applied, in its own table. A line promotions may not touch (a price typed
    // for this sale, a club list, a package with its own price) has no base, so the core knows not to revalidate it.
    // Like the lines, they are written once with the pending sale and never change.
    sql: `
      ALTER TABLE sale_line ADD COLUMN promotion_base_cents INTEGER CHECK (promotion_base_cents IS NULL OR promotion_base_cents >= line_total_cents);

      CREATE TABLE sale_line_promotion (
        sale_line_id TEXT NOT NULL REFERENCES sale_line (id),
        position INTEGER NOT NULL CHECK (position >= 1),
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        rule_id TEXT NOT NULL,
        rule_revision INTEGER NOT NULL CHECK (rule_revision >= 1),
        rule_name TEXT NOT NULL CHECK (length(rule_name) > 0),
        discount_cents INTEGER NOT NULL CHECK (discount_cents > 0),
        PRIMARY KEY (sale_line_id, position)
      ) STRICT;

      CREATE INDEX sale_line_promotion_by_sale ON sale_line_promotion (sale_id);

      CREATE TRIGGER sale_line_promotion_only_while_pending BEFORE INSERT ON sale_line_promotion
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'promotions can only be added to a pending sale'); END;
      CREATE TRIGGER sale_line_promotion_never_changes BEFORE UPDATE ON sale_line_promotion
      BEGIN SELECT RAISE(ABORT, 'a promotion of a sale line never changes'); END;
      CREATE TRIGGER sale_line_promotion_is_never_deleted BEFORE DELETE ON sale_line_promotion
      BEGIN SELECT RAISE(ABORT, 'a promotion of a sale line is never deleted'); END;
    `,
  },
  {
    version: 50,
    name: 'create_controlled_products',
    // F4-16, F4-17 and F4-20 (ADR 0148). A product may be followed by lot and expiry or by serial number, and may ask the
    // cashier to confirm the age of the buyer; every other product stays exactly as it was. The lots and the serials are
    // ledgers of their own next to stock_movement: the stock of a product is still the sum of its movements, and the
    // movements of its lots say how part of it splits by lot. Nothing here is ever edited or deleted.
    sql: `
      ALTER TABLE product ADD COLUMN stock_tracking TEXT NOT NULL DEFAULT 'none' CHECK (stock_tracking IN ('none', 'lot', 'serial'));
      ALTER TABLE product ADD COLUMN age_restricted INTEGER NOT NULL DEFAULT 0 CHECK (age_restricted IN (0, 1));

      CREATE TABLE stock_lot (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
        expires_on TEXT CHECK (expires_on IS NULL OR expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, product_id, code)
      ) STRICT;

      CREATE TABLE stock_lot_movement (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        lot_id TEXT NOT NULL REFERENCES stock_lot (id),
        product_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'write_off')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli <> 0),
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE (tenant_id, source, source_id, lot_id)
      ) STRICT;

      CREATE INDEX stock_lot_movement_by_lot ON stock_lot_movement (tenant_id, lot_id);
      CREATE INDEX stock_lot_movement_by_source ON stock_lot_movement (tenant_id, source, source_id);

      CREATE TABLE product_serial (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        serial_number TEXT NOT NULL CHECK (length(serial_number) BETWEEN 1 AND 60 AND serial_number = upper(trim(serial_number))),
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, serial_number)
      ) STRICT;

      CREATE INDEX product_serial_by_product ON product_serial (tenant_id, product_id);

      CREATE TABLE serial_movement (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        serial_id TEXT NOT NULL REFERENCES product_serial (id),
        kind TEXT NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return')),
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE (tenant_id, source, source_id, serial_id)
      ) STRICT;

      CREATE INDEX serial_movement_by_serial ON serial_movement (tenant_id, serial_id);
      CREATE INDEX serial_movement_by_source ON serial_movement (tenant_id, source, source_id);

      -- What the cashier chose for a line before it was paid: the serials of a serialized product, or the lot to take
      -- first. Written with the pending sale, like its lines.
      CREATE TABLE sale_line_choice (
        sale_line_id TEXT NOT NULL REFERENCES sale_line (id),
        position INTEGER NOT NULL CHECK (position >= 1),
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        serial_number TEXT,
        lot_id TEXT REFERENCES stock_lot (id),
        CHECK ((serial_number IS NULL) <> (lot_id IS NULL)),
        PRIMARY KEY (sale_line_id, position)
      ) STRICT;

      CREATE INDEX sale_line_choice_by_sale ON sale_line_choice (sale_id);

      -- The cashier confirmed the age of the buyer of a sale with a restricted product: one per sale.
      CREATE TABLE sale_age_check (
        sale_id TEXT PRIMARY KEY REFERENCES sale (id),
        tenant_id TEXT NOT NULL,
        confirmed_by TEXT NOT NULL,
        confirmed_at TEXT NOT NULL
      ) STRICT;

      CREATE TRIGGER sale_line_choice_only_while_pending BEFORE INSERT ON sale_line_choice
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a choice can only be added to a pending sale'); END;
      CREATE TRIGGER sale_age_check_only_while_pending BEFORE INSERT ON sale_age_check
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'an age check can only be added to a pending sale'); END;

      CREATE TRIGGER stock_lot_never_changes BEFORE UPDATE ON stock_lot BEGIN SELECT RAISE(ABORT, 'a lot never changes'); END;
      CREATE TRIGGER stock_lot_is_never_deleted BEFORE DELETE ON stock_lot BEGIN SELECT RAISE(ABORT, 'a lot is never deleted'); END;
      CREATE TRIGGER stock_lot_movement_never_changes BEFORE UPDATE ON stock_lot_movement BEGIN SELECT RAISE(ABORT, 'a lot movement never changes'); END;
      CREATE TRIGGER stock_lot_movement_is_never_deleted BEFORE DELETE ON stock_lot_movement BEGIN SELECT RAISE(ABORT, 'a lot movement is never deleted'); END;
      CREATE TRIGGER product_serial_never_changes BEFORE UPDATE ON product_serial BEGIN SELECT RAISE(ABORT, 'a serial never changes'); END;
      CREATE TRIGGER product_serial_is_never_deleted BEFORE DELETE ON product_serial BEGIN SELECT RAISE(ABORT, 'a serial is never deleted'); END;
      CREATE TRIGGER serial_movement_never_changes BEFORE UPDATE ON serial_movement BEGIN SELECT RAISE(ABORT, 'a serial movement never changes'); END;
      CREATE TRIGGER serial_movement_is_never_deleted BEFORE DELETE ON serial_movement BEGIN SELECT RAISE(ABORT, 'a serial movement is never deleted'); END;
      CREATE TRIGGER sale_line_choice_never_changes BEFORE UPDATE ON sale_line_choice BEGIN SELECT RAISE(ABORT, 'a choice of a sale line never changes'); END;
      CREATE TRIGGER sale_line_choice_is_never_deleted BEFORE DELETE ON sale_line_choice BEGIN SELECT RAISE(ABORT, 'a choice of a sale line is never deleted'); END;
      CREATE TRIGGER sale_age_check_never_changes BEFORE UPDATE ON sale_age_check BEGIN SELECT RAISE(ABORT, 'an age check never changes'); END;
      CREATE TRIGGER sale_age_check_is_never_deleted BEFORE DELETE ON sale_age_check BEGIN SELECT RAISE(ABORT, 'an age check is never deleted'); END;
    `,
  },
  {
    version: 51,
    name: 'create_recipes_and_modifiers',
    // F4-13 and F4-14 (ADR 0152). A product sold by the piece may have a recipe and groups of modifiers, which the owner
    // sets in the panel and the pull brings inside the product; an ingredient may be a product that is never rung up. The
    // configuration is replaced whole by each pull of the product. What a line took is copied onto the sale while it is
    // pending, so completing it posts exactly what the ticket showed, and a sale never changes afterwards.
    sql: `
      ALTER TABLE product ADD COLUMN sellable INTEGER NOT NULL DEFAULT 1 CHECK (sellable IN (0, 1));

      CREATE TABLE product_recipe_item (
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        ingredient_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 30),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        PRIMARY KEY (tenant_id, product_id, ingredient_id)
      ) STRICT;

      CREATE TABLE product_modifier_group (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        min_selections INTEGER NOT NULL CHECK (min_selections >= 0),
        max_selections INTEGER NOT NULL CHECK (max_selections >= 1),
        CHECK (min_selections <= max_selections)
      ) STRICT;

      CREATE INDEX product_modifier_group_by_product ON product_modifier_group (tenant_id, product_id, position);

      CREATE TABLE product_modifier_option (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        group_id TEXT NOT NULL REFERENCES product_modifier_group (id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 30),
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0)
      ) STRICT;

      CREATE INDEX product_modifier_option_by_group ON product_modifier_option (group_id, position);

      CREATE TABLE product_modifier_option_ingredient (
        option_id TEXT NOT NULL REFERENCES product_modifier_option (id) ON DELETE CASCADE,
        ingredient_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 30),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        PRIMARY KEY (option_id, ingredient_id)
      ) STRICT;

      -- A line of a product with a recipe is made at the moment: its own stock does not move, its ingredients do.
      ALTER TABLE sale_line ADD COLUMN made_to_order INTEGER NOT NULL DEFAULT 0 CHECK (made_to_order IN (0, 1));

      CREATE TABLE sale_line_modifier (
        sale_line_id TEXT NOT NULL REFERENCES sale_line (id),
        position INTEGER NOT NULL CHECK (position >= 1),
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        option_id TEXT NOT NULL,
        group_name TEXT NOT NULL,
        option_name TEXT NOT NULL,
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        PRIMARY KEY (sale_line_id, position)
      ) STRICT;

      CREATE INDEX sale_line_modifier_by_sale ON sale_line_modifier (sale_id);

      CREATE TABLE sale_line_ingredient (
        sale_line_id TEXT NOT NULL REFERENCES sale_line (id),
        product_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        position INTEGER NOT NULL CHECK (position >= 1),
        unit TEXT NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        PRIMARY KEY (sale_line_id, product_id)
      ) STRICT;

      CREATE INDEX sale_line_ingredient_by_sale ON sale_line_ingredient (sale_id);

      CREATE TRIGGER sale_line_modifier_only_while_pending BEFORE INSERT ON sale_line_modifier
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a modifier can only be added to a pending sale'); END;
      CREATE TRIGGER sale_line_ingredient_only_while_pending BEFORE INSERT ON sale_line_ingredient
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'an ingredient can only be added to a pending sale'); END;
      CREATE TRIGGER sale_line_modifier_never_changes BEFORE UPDATE ON sale_line_modifier BEGIN SELECT RAISE(ABORT, 'a modifier of a sale line never changes'); END;
      CREATE TRIGGER sale_line_modifier_is_never_deleted BEFORE DELETE ON sale_line_modifier BEGIN SELECT RAISE(ABORT, 'a modifier of a sale line is never deleted'); END;
      CREATE TRIGGER sale_line_ingredient_never_changes BEFORE UPDATE ON sale_line_ingredient BEGIN SELECT RAISE(ABORT, 'an ingredient of a sale line never changes'); END;
      CREATE TRIGGER sale_line_ingredient_is_never_deleted BEFORE DELETE ON sale_line_ingredient BEGIN SELECT RAISE(ABORT, 'an ingredient of a sale line is never deleted'); END;
    `,
  },
  {
    version: 52,
    name: 'create_branches_and_transfers',
    // F4-05 and F4-06 (ADR 0151). branch is the directory of the branches of the business, as the branch feed of the core
    // sends it, and branch_pull_state is the cursor of that feed, apart from the one of the catalog. A transfer is sent by a
    // register of the source and received by a register of the destination, and the register keeps what it saw of it in four
    // tables of only adding: the transfer, its lines, its receipt and what arrived of each line. Its state is computed. The
    // stock moves through two new types of the ledger. The lot and serial ledgers are built again because SQLite cannot drop
    // a CHECK: nothing points to them, and dropping a table fires none of its triggers.
    sql: `
      CREATE TABLE branch (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        code TEXT NOT NULL CHECK (length(trim(code)) > 0),
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        is_own INTEGER NOT NULL DEFAULT 0 CHECK (is_own IN (0, 1)),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE UNIQUE INDEX branch_one_own_per_tenant ON branch (tenant_id) WHERE is_own = 1;

      CREATE TABLE branch_pull_state (
        tenant_id TEXT PRIMARY KEY,
        cursor TEXT NOT NULL DEFAULT '0' CHECK (cursor GLOB '[0-9]*' AND cursor NOT GLOB '*[^0-9]*'),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE stock_transfer (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        source_branch_id TEXT NOT NULL,
        destination_branch_id TEXT NOT NULL,
        sent_by TEXT NOT NULL,
        note TEXT CHECK (note IS NULL OR length(note) <= 500),
        sent_at TEXT NOT NULL,
        CHECK (source_branch_id <> destination_branch_id)
      ) STRICT;

      CREATE INDEX stock_transfer_by_destination ON stock_transfer (tenant_id, destination_branch_id);
      CREATE INDEX stock_transfer_by_source ON stock_transfer (tenant_id, source_branch_id);

      CREATE TABLE stock_transfer_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        transfer_id TEXT NOT NULL REFERENCES stock_transfer (id),
        position INTEGER NOT NULL CHECK (position >= 1),
        product_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli >= 1),
        -- The lots and serials that left with the line, as JSON, so the destination can receive them.
        trace TEXT NOT NULL DEFAULT '{"lots":[],"serials":[]}' CHECK (json_valid(trace)),
        UNIQUE (transfer_id, position)
      ) STRICT;

      CREATE TABLE stock_transfer_receipt (
        transfer_id TEXT PRIMARY KEY REFERENCES stock_transfer (id),
        tenant_id TEXT NOT NULL,
        received_by TEXT NOT NULL,
        note TEXT CHECK (note IS NULL OR length(note) <= 500),
        received_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE stock_transfer_receipt_line (
        line_id TEXT PRIMARY KEY REFERENCES stock_transfer_line (id),
        tenant_id TEXT NOT NULL,
        transfer_id TEXT NOT NULL REFERENCES stock_transfer (id),
        received_milli INTEGER NOT NULL CHECK (received_milli >= 0)
      ) STRICT;

      CREATE TRIGGER stock_transfer_never_changes BEFORE UPDATE ON stock_transfer BEGIN SELECT RAISE(ABORT, 'a transfer never changes'); END;
      CREATE TRIGGER stock_transfer_is_never_deleted BEFORE DELETE ON stock_transfer BEGIN SELECT RAISE(ABORT, 'a transfer is never deleted'); END;
      CREATE TRIGGER stock_transfer_line_never_changes BEFORE UPDATE ON stock_transfer_line BEGIN SELECT RAISE(ABORT, 'a line of a transfer never changes'); END;
      CREATE TRIGGER stock_transfer_line_is_never_deleted BEFORE DELETE ON stock_transfer_line BEGIN SELECT RAISE(ABORT, 'a line of a transfer is never deleted'); END;
      CREATE TRIGGER stock_transfer_receipt_never_changes BEFORE UPDATE ON stock_transfer_receipt BEGIN SELECT RAISE(ABORT, 'a receipt of a transfer never changes'); END;
      CREATE TRIGGER stock_transfer_receipt_is_never_deleted BEFORE DELETE ON stock_transfer_receipt BEGIN SELECT RAISE(ABORT, 'a receipt of a transfer is never deleted'); END;
      CREATE TRIGGER stock_transfer_receipt_line_never_changes BEFORE UPDATE ON stock_transfer_receipt_line BEGIN SELECT RAISE(ABORT, 'a received line never changes'); END;
      CREATE TRIGGER stock_transfer_receipt_line_is_never_deleted BEFORE DELETE ON stock_transfer_receipt_line BEGIN SELECT RAISE(ABORT, 'a received line is never deleted'); END;

      DROP TRIGGER stock_movement_has_known_type;
      CREATE TRIGGER stock_movement_has_known_type BEFORE INSERT ON stock_movement
      WHEN NEW.type NOT IN ('opening_balance', 'sale', 'return', 'adjustment', 'waste', 'purchase', 'repair_part', 'transfer_out', 'transfer_in')
      BEGIN SELECT RAISE(ABORT, 'unknown stock movement type'); END;

      CREATE TABLE stock_lot_movement_rebuilt (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        lot_id TEXT NOT NULL REFERENCES stock_lot (id),
        product_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'write_off', 'transfer_out', 'transfer_in')),
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli <> 0),
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE (tenant_id, source, source_id, lot_id)
      ) STRICT;
      INSERT INTO stock_lot_movement_rebuilt (id, tenant_id, lot_id, product_id, kind, quantity_milli, source, source_id, occurred_at)
      SELECT id, tenant_id, lot_id, product_id, kind, quantity_milli, source, source_id, occurred_at FROM stock_lot_movement ORDER BY rowid;
      DROP TABLE stock_lot_movement;
      ALTER TABLE stock_lot_movement_rebuilt RENAME TO stock_lot_movement;
      CREATE INDEX stock_lot_movement_by_lot ON stock_lot_movement (tenant_id, lot_id);
      CREATE INDEX stock_lot_movement_by_source ON stock_lot_movement (tenant_id, source, source_id);
      CREATE TRIGGER stock_lot_movement_never_changes BEFORE UPDATE ON stock_lot_movement BEGIN SELECT RAISE(ABORT, 'a lot movement never changes'); END;
      CREATE TRIGGER stock_lot_movement_is_never_deleted BEFORE DELETE ON stock_lot_movement BEGIN SELECT RAISE(ABORT, 'a lot movement is never deleted'); END;

      CREATE TABLE serial_movement_rebuilt (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        serial_id TEXT NOT NULL REFERENCES product_serial (id),
        kind TEXT NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'transfer_out', 'transfer_in')),
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE (tenant_id, source, source_id, serial_id)
      ) STRICT;
      INSERT INTO serial_movement_rebuilt (id, tenant_id, serial_id, kind, source, source_id, occurred_at)
      SELECT id, tenant_id, serial_id, kind, source, source_id, occurred_at FROM serial_movement ORDER BY rowid;
      DROP TABLE serial_movement;
      ALTER TABLE serial_movement_rebuilt RENAME TO serial_movement;
      CREATE INDEX serial_movement_by_serial ON serial_movement (tenant_id, serial_id);
      CREATE INDEX serial_movement_by_source ON serial_movement (tenant_id, source, source_id);
      CREATE TRIGGER serial_movement_never_changes BEFORE UPDATE ON serial_movement BEGIN SELECT RAISE(ABORT, 'a serial movement never changes'); END;
      CREATE TRIGGER serial_movement_is_never_deleted BEFORE DELETE ON serial_movement BEGIN SELECT RAISE(ABORT, 'a serial movement is never deleted'); END;
    `,
  },
  {
    version: 53,
    name: 'record_sale_coupons',
    // F3-15 (ADR 0153). The coupon a sale used, written with the pending sale like its age check, so the core counts the
    // use once by its id. And the copy of each coupon the core validated online, so without internet the register accepts
    // for seven days a coupon of many uses without limits, and tells the cashier why it refuses any other.
    sql: `
      CREATE TABLE sale_coupon (
        sale_id TEXT PRIMARY KEY REFERENCES sale (id),
        tenant_id TEXT NOT NULL,
        redemption_id TEXT NOT NULL,
        coupon_id TEXT NOT NULL,
        code TEXT NOT NULL,
        coupon_revision INTEGER NOT NULL CHECK (coupon_revision >= 1),
        offline INTEGER NOT NULL CHECK (offline IN (0, 1))
      ) STRICT;

      CREATE INDEX sale_coupon_by_redemption ON sale_coupon (tenant_id, redemption_id);

      CREATE TRIGGER sale_coupon_only_while_pending BEFORE INSERT ON sale_coupon
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a coupon can only be added to a pending sale'); END;
      CREATE TRIGGER sale_coupon_never_changes BEFORE UPDATE ON sale_coupon BEGIN SELECT RAISE(ABORT, 'the coupon of a sale never changes'); END;
      CREATE TRIGGER sale_coupon_is_never_deleted BEFORE DELETE ON sale_coupon BEGIN SELECT RAISE(ABORT, 'the coupon of a sale is never deleted'); END;

      -- A copy, replaced each time the core validates the coupon again.
      CREATE TABLE coupon_cache (
        tenant_id TEXT NOT NULL,
        code TEXT NOT NULL,
        coupon_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        definition TEXT NOT NULL,
        validated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, code)
      ) STRICT;
    `,
  },
  {
    version: 54,
    name: 'create_tables_and_prescriptions',
    // F4-19 and F4-21 (ADR 0158). The setup the core sends whole (modules, tables of this branch, kitchen stations) is a
    // copy replaced on each read. The open check of a table lives here and survives a restart; when a sale that charges
    // some of its lines is completed, a trigger marks them charged in the same transaction, and the check closes itself
    // once nothing is left open. A product may ask for the medical prescription, which each line it sold keeps.
    sql: `
      CREATE TABLE business_setup (
        tenant_id TEXT PRIMARY KEY,
        dining INTEGER NOT NULL CHECK (dining IN (0, 1)),
        pharmacy INTEGER NOT NULL CHECK (pharmacy IN (0, 1)),
        read_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE dining_table (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
        area TEXT,
        seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 30),
        grid_x INTEGER NOT NULL CHECK (grid_x BETWEEN 0 AND 11),
        grid_y INTEGER NOT NULL CHECK (grid_y BETWEEN 0 AND 7)
      ) STRICT;

      CREATE TABLE kitchen_station (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
        position INTEGER NOT NULL CHECK (position >= 1)
      ) STRICT;

      CREATE TABLE kitchen_station_product (
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        station_id TEXT NOT NULL,
        PRIMARY KEY (tenant_id, product_id)
      ) STRICT;

      -- Chosen on this register: the shared printer of each station. Without one, its tickets go to the ticket printer.
      CREATE TABLE kitchen_station_printer (
        tenant_id TEXT NOT NULL,
        station_id TEXT NOT NULL,
        share_path TEXT NOT NULL CHECK (length(share_path) BETWEEN 1 AND 200),
        PRIMARY KEY (tenant_id, station_id)
      ) STRICT;

      CREATE TABLE table_order (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        table_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        covers INTEGER NOT NULL CHECK (covers BETWEEN 1 AND 99),
        status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'merged', 'cancelled')),
        opened_by TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        merged_into TEXT REFERENCES table_order (id),
        closed_at TEXT,
        CHECK ((status = 'merged') = (merged_into IS NOT NULL)),
        CHECK ((status = 'open') = (closed_at IS NULL))
      ) STRICT;

      -- One open check per table.
      CREATE UNIQUE INDEX table_order_one_open ON table_order (tenant_id, table_id) WHERE status = 'open';

      CREATE TABLE kitchen_ticket (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES table_order (id),
        station_id TEXT,
        station_name TEXT NOT NULL,
        number INTEGER NOT NULL CHECK (number >= 1),
        kind TEXT NOT NULL CHECK (kind IN ('order', 'void')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        printed_at TEXT
      ) STRICT;

      CREATE INDEX kitchen_ticket_by_order ON kitchen_ticket (tenant_id, order_id);

      CREATE TABLE table_order_line (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES table_order (id),
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        -- The options the customer chose (ADR 0152), as the sale prices them again: a JSON array of option ids.
        modifier_option_ids TEXT NOT NULL DEFAULT '[]',
        note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 120),
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        ticket_id TEXT REFERENCES kitchen_ticket (id),
        voided_at TEXT,
        voided_by TEXT,
        void_reason TEXT,
        charged_sale_id TEXT REFERENCES sale (id),
        CHECK ((voided_at IS NULL) = (voided_by IS NULL)),
        CHECK (voided_at IS NULL OR charged_sale_id IS NULL)
      ) STRICT;

      CREATE INDEX table_order_line_by_order ON table_order_line (tenant_id, order_id);

      -- The lines a void ticket cancels; an order ticket's lines are the ones whose ticket_id is it.
      CREATE TABLE kitchen_ticket_void (
        ticket_id TEXT NOT NULL REFERENCES kitchen_ticket (id),
        line_id TEXT NOT NULL REFERENCES table_order_line (id),
        PRIMARY KEY (ticket_id, line_id)
      ) STRICT;

      -- A charged line, and a check that is no longer open, never change again.
      CREATE TRIGGER table_order_line_charged_never_changes BEFORE UPDATE ON table_order_line
      WHEN OLD.charged_sale_id IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a charged line never changes'); END;
      CREATE TRIGGER table_order_line_is_never_deleted_once_sent BEFORE DELETE ON table_order_line
      WHEN OLD.ticket_id IS NOT NULL OR OLD.charged_sale_id IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a line sent to the kitchen is voided, never deleted'); END;
      CREATE TRIGGER table_order_closed_never_changes BEFORE UPDATE ON table_order
      WHEN OLD.status <> 'open'
      BEGIN SELECT RAISE(ABORT, 'a check that is no longer open never changes'); END;
      CREATE TRIGGER table_order_is_never_deleted BEFORE DELETE ON table_order BEGIN SELECT RAISE(ABORT, 'a check is never deleted'); END;
      CREATE TRIGGER kitchen_ticket_is_never_deleted BEFORE DELETE ON kitchen_ticket BEGIN SELECT RAISE(ABORT, 'a kitchen ticket is never deleted'); END;

      -- The table a pending sale charges, and which of its lines.
      CREATE TABLE sale_dining (
        sale_id TEXT PRIMARY KEY REFERENCES sale (id),
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES table_order (id),
        table_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        covers INTEGER NOT NULL CHECK (covers BETWEEN 1 AND 99)
      ) STRICT;

      CREATE TABLE sale_dining_line (
        sale_id TEXT NOT NULL REFERENCES sale_dining (sale_id),
        line_id TEXT NOT NULL REFERENCES table_order_line (id),
        PRIMARY KEY (sale_id, line_id)
      ) STRICT;

      CREATE TRIGGER sale_dining_only_while_pending BEFORE INSERT ON sale_dining
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a table can only be added to a pending sale'); END;
      CREATE TRIGGER sale_dining_never_changes BEFORE UPDATE ON sale_dining BEGIN SELECT RAISE(ABORT, 'the table of a sale never changes'); END;
      CREATE TRIGGER sale_dining_is_never_deleted BEFORE DELETE ON sale_dining BEGIN SELECT RAISE(ABORT, 'the table of a sale is never deleted'); END;
      CREATE TRIGGER sale_dining_line_never_changes BEFORE UPDATE ON sale_dining_line BEGIN SELECT RAISE(ABORT, 'a charged line of a table never changes'); END;
      CREATE TRIGGER sale_dining_line_is_never_deleted BEFORE DELETE ON sale_dining_line BEGIN SELECT RAISE(ABORT, 'a charged line of a table is never deleted'); END;

      -- Completing the sale charges its lines of the table, and closes the check once nothing of it is left open.
      CREATE TRIGGER sale_dining_charges_its_lines AFTER UPDATE OF status ON sale
      WHEN NEW.status = 'completed' AND OLD.status <> 'completed' AND EXISTS (SELECT 1 FROM sale_dining WHERE sale_id = NEW.id)
      BEGIN
        UPDATE table_order_line SET charged_sale_id = NEW.id
        WHERE id IN (SELECT line_id FROM sale_dining_line WHERE sale_id = NEW.id) AND charged_sale_id IS NULL AND voided_at IS NULL;
        UPDATE table_order SET status = 'closed', closed_at = NEW.resolved_at
        WHERE id = (SELECT order_id FROM sale_dining WHERE sale_id = NEW.id) AND status = 'open'
          AND NOT EXISTS (SELECT 1 FROM table_order_line l WHERE l.order_id = table_order.id AND l.voided_at IS NULL AND l.charged_sale_id IS NULL);
      END;

      ALTER TABLE product ADD COLUMN prescription TEXT NOT NULL DEFAULT 'none' CHECK (prescription IN ('none', 'required', 'retained'));

      CREATE TABLE sale_line_prescription (
        sale_line_id TEXT PRIMARY KEY REFERENCES sale_line (id),
        tenant_id TEXT NOT NULL,
        sale_id TEXT NOT NULL REFERENCES sale (id),
        doctor_name TEXT NOT NULL CHECK (length(doctor_name) BETWEEN 3 AND 120),
        doctor_license TEXT NOT NULL CHECK (length(doctor_license) BETWEEN 7 AND 8 AND doctor_license NOT GLOB '*[^0-9]*'),
        issued_on TEXT NOT NULL CHECK (issued_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
        folio TEXT CHECK (folio IS NULL OR length(folio) BETWEEN 1 AND 40),
        retained INTEGER NOT NULL CHECK (retained IN (0, 1))
      ) STRICT;

      CREATE INDEX sale_line_prescription_by_sale ON sale_line_prescription (sale_id);

      CREATE TRIGGER sale_line_prescription_only_while_pending BEFORE INSERT ON sale_line_prescription
      WHEN (SELECT status FROM sale WHERE id = NEW.sale_id) IS NOT 'pending_payment'
      BEGIN SELECT RAISE(ABORT, 'a prescription can only be added to a pending sale'); END;
      CREATE TRIGGER sale_line_prescription_never_changes BEFORE UPDATE ON sale_line_prescription BEGIN SELECT RAISE(ABORT, 'a prescription never changes'); END;
      CREATE TRIGGER sale_line_prescription_is_never_deleted BEFORE DELETE ON sale_line_prescription BEGIN SELECT RAISE(ABORT, 'a prescription is never deleted'); END;
    `,
  },
  {
    version: 55,
    name: 'create_repair_photos',
    // F2-18 (ADR 0164). The photos of a received device. The file lives in the repair-photos folder of the register, never in
    // this database, so neither the database nor its backup before migrating grows with them; this row keeps what the core
    // needs to receive it once (its UUIDv7 and SHA-256) and whether it already reached the private storage of the core.
    sql: `
      CREATE TABLE repair_photo (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES repair_order (id),
        file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 80),
        content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        taken_at TEXT NOT NULL,
        taken_by TEXT NOT NULL,
        upload_status TEXT NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'uploaded', 'rejected')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 300),
        uploaded_at TEXT
      ) STRICT;

      CREATE INDEX repair_photo_by_order ON repair_photo (tenant_id, order_id, taken_at);
      CREATE INDEX repair_photo_pending ON repair_photo (tenant_id, upload_status, taken_at);

      CREATE TRIGGER repair_photo_file_never_changes BEFORE UPDATE OF id, tenant_id, order_id, file_name, content_type, size_bytes, sha256, taken_at, taken_by ON repair_photo
      BEGIN SELECT RAISE(ABORT, 'a repair photo never changes'); END;
      CREATE TRIGGER repair_photo_is_never_deleted BEFORE DELETE ON repair_photo BEGIN SELECT RAISE(ABORT, 'a repair photo is never deleted'); END;
    `,
  },
];
