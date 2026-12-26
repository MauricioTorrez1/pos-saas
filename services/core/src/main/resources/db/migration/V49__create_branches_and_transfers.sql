-- F4-05 and F4-06: several branches per business, stock transfers between them, and the branch feed (ADR 0150).
--
-- Every business already has a branch and every register belongs to one (V1). This migration marks one branch per
-- business as the main one (creating it where a business has none), so every record that has no register of its own
-- counts there, and nothing changes for a business with a single branch.

-- The main branch ---------------------------------------------------------------------------------------------------

ALTER TABLE branch ADD COLUMN is_main boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX branch_one_main_per_tenant ON branch (tenant_id) WHERE is_main;

-- A business without a branch gets one; the oldest branch of each business becomes its main one. The migration role
-- owns the tables, so row-level security does not hide any business from it.
INSERT INTO branch (id, tenant_id, code, name)
SELECT uuid_v7(), t.id, 'MATRIZ', 'Sucursal principal'
FROM tenant t
WHERE NOT EXISTS (SELECT 1 FROM branch b WHERE b.tenant_id = t.id);

UPDATE branch b SET is_main = true
WHERE b.id = (SELECT first.id FROM branch first WHERE first.tenant_id = b.tenant_id ORDER BY first.created_at, first.id LIMIT 1);

-- The main branch of the business of the transaction: the marked one, or else the oldest (a business created later by
-- hand may not mark one). Row-level security applies, as for any query of the application.
CREATE FUNCTION main_branch_id() RETURNS uuid
    LANGUAGE sql STABLE AS
$$
SELECT id FROM branch WHERE tenant_id = current_tenant_id() ORDER BY is_main DESC, created_at, id LIMIT 1
$$;

-- A register never moves to another branch: its sales, cuts and stock are counted in the branch it was enrolled in.
CREATE FUNCTION keep_register_branch() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
        RAISE EXCEPTION 'a register never moves to another branch';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER register_branch_never_changes BEFORE UPDATE ON register FOR EACH ROW EXECUTE FUNCTION keep_register_branch();

-- The main branch is never removed nor unmarked: every record without a register belongs to it.
CREATE FUNCTION keep_main_branch() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'a branch is never deleted';
    END IF;
    IF OLD.is_main AND NOT NEW.is_main THEN
        RAISE EXCEPTION 'the main branch stays the main branch';
    END IF;
    IF NEW.code IS DISTINCT FROM OLD.code THEN
        RAISE EXCEPTION 'the code of a branch never changes';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER branch_keeps_its_identity BEFORE UPDATE OR DELETE ON branch FOR EACH ROW EXECUTE FUNCTION keep_main_branch();

-- The branch of a stock entry ----------------------------------------------------------------------------------------

-- Every other ledger finds its branch through the register of its operation. A receipt's op_id is not always the
-- operation's (a purchase uses the line), so it keeps its branch; NULL is the main branch, where every receipt written
-- before this migration was made.
ALTER TABLE stock_receipt ADD COLUMN branch_id uuid;
ALTER TABLE stock_receipt
    ADD CONSTRAINT stock_receipt_branch_fk FOREIGN KEY (tenant_id, branch_id) REFERENCES branch (tenant_id, id);

-- Transfers ---------------------------------------------------------------------------------------------------------

-- What a register of the source branch sent. The state (sent, received, received with differences) is computed from
-- the receipt, never stored.
CREATE TABLE stock_transfer
(
    tenant_id             uuid        NOT NULL DEFAULT current_tenant_id(),
    id                    uuid        NOT NULL,
    op_id                 uuid        NOT NULL,
    source_branch_id      uuid        NOT NULL,
    destination_branch_id uuid        NOT NULL,
    sent_by               uuid        NOT NULL,
    note                  text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    sent_at               timestamptz NOT NULL,
    received_at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT stock_transfer_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT stock_transfer_op_unique UNIQUE (tenant_id, op_id),
    CONSTRAINT stock_transfer_two_branches CHECK (source_branch_id <> destination_branch_id),
    CONSTRAINT stock_transfer_source_fk FOREIGN KEY (tenant_id, source_branch_id) REFERENCES branch (tenant_id, id),
    CONSTRAINT stock_transfer_destination_fk FOREIGN KEY (tenant_id, destination_branch_id) REFERENCES branch (tenant_id, id)
);

CREATE INDEX stock_transfer_source_idx ON stock_transfer (tenant_id, source_branch_id, sent_at);
CREATE INDEX stock_transfer_destination_idx ON stock_transfer (tenant_id, destination_branch_id, sent_at);

-- One product of a transfer. Like sale_line, it does not reference product: a transfer never goes to quarantine
-- because the catalog of the core is behind.
CREATE TABLE stock_transfer_line
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    id             uuid   NOT NULL,
    transfer_id    uuid   NOT NULL,
    position       integer NOT NULL CHECK (position >= 1),
    product_id     uuid   NOT NULL,
    quantity_milli bigint NOT NULL CHECK (quantity_milli >= 1),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT stock_transfer_line_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT stock_transfer_line_position_unique UNIQUE (tenant_id, transfer_id, position),
    CONSTRAINT stock_transfer_line_transfer_fk FOREIGN KEY (tenant_id, transfer_id) REFERENCES stock_transfer (tenant_id, id)
);

CREATE INDEX stock_transfer_line_product_idx ON stock_transfer_line (tenant_id, product_id);

-- The receipt of a transfer at its destination: one per transfer, written by the first register that received it.
CREATE TABLE stock_transfer_receipt
(
    tenant_id   uuid        NOT NULL DEFAULT current_tenant_id(),
    transfer_id uuid        NOT NULL,
    op_id       uuid        NOT NULL,
    received_by uuid        NOT NULL,
    note        text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    received_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, transfer_id),
    CONSTRAINT stock_transfer_receipt_op_unique UNIQUE (tenant_id, op_id),
    CONSTRAINT stock_transfer_receipt_transfer_fk FOREIGN KEY (tenant_id, transfer_id) REFERENCES stock_transfer (tenant_id, id)
);

-- What arrived of each line. Zero is allowed: nothing of that product arrived.
CREATE TABLE stock_transfer_receipt_line
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    line_id        uuid   NOT NULL,
    transfer_id    uuid   NOT NULL,
    received_milli bigint NOT NULL CHECK (received_milli >= 0),
    PRIMARY KEY (tenant_id, line_id),
    CONSTRAINT stock_transfer_receipt_line_line_fk FOREIGN KEY (tenant_id, line_id) REFERENCES stock_transfer_line (tenant_id, id),
    CONSTRAINT stock_transfer_receipt_line_receipt_fk FOREIGN KEY (tenant_id, transfer_id) REFERENCES stock_transfer_receipt (tenant_id, transfer_id)
);

DO
$$
    DECLARE
        record_table text;
    BEGIN
        FOREACH record_table IN ARRAY ARRAY ['stock_transfer', 'stock_transfer_line', 'stock_transfer_receipt', 'stock_transfer_receipt_line']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', record_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', record_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               record_table || '_isolation', record_table);
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               record_table || '_append_only', record_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', record_table);
            END LOOP;
    END
$$;

-- Lots and serials move with a transfer ------------------------------------------------------------------------------

-- What leaves the lots of the source when it is sent, and enters lots at the destination when it is received. The
-- source of the movement is the transfer line, once when sent and once when received.
ALTER TABLE stock_lot_movement DROP CONSTRAINT stock_lot_movement_kind_check;
ALTER TABLE stock_lot_movement
    ADD CONSTRAINT stock_lot_movement_kind_check
        CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'write_off', 'transfer_out', 'transfer_in'));
ALTER TABLE stock_lot_movement DROP CONSTRAINT stock_lot_movement_source_check;
ALTER TABLE stock_lot_movement
    ADD CONSTRAINT stock_lot_movement_source_check
        CHECK (source IN ('sale_line', 'return_line', 'receipt_line', 'registration', 'adjustment', 'transfer_sent', 'transfer_received'));
ALTER TABLE stock_lot_movement DROP CONSTRAINT stock_lot_movement_sign;
ALTER TABLE stock_lot_movement
    ADD CONSTRAINT stock_lot_movement_sign CHECK ((kind IN ('receipt', 'registration', 'return', 'transfer_in')) = (quantity_milli > 0));

ALTER TABLE serial_movement DROP CONSTRAINT serial_movement_kind_check;
ALTER TABLE serial_movement
    ADD CONSTRAINT serial_movement_kind_check CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'transfer_out', 'transfer_in'));
ALTER TABLE serial_movement DROP CONSTRAINT serial_movement_source_check;
ALTER TABLE serial_movement
    ADD CONSTRAINT serial_movement_source_check
        CHECK (source IN ('sale_line', 'return_line', 'receipt_line', 'registration', 'transfer_sent', 'transfer_received'));

-- The branch feed ----------------------------------------------------------------------------------------------------

-- A register older than this version stops pulling when it meets an entity type it does not know (ADR 0048), so the
-- transfers, lots and serials go to a channel of their own that only a newer register asks for, with its own cursor.
-- A branch change with no branch goes to every branch.
ALTER TABLE sync_change ADD COLUMN channel text NOT NULL DEFAULT 'tenant' CONSTRAINT sync_change_channel_known CHECK (channel IN ('tenant', 'branch'));
ALTER TABLE sync_change ADD COLUMN branch_id uuid;
ALTER TABLE sync_change ADD CONSTRAINT sync_change_branch_only_in_branch_channel CHECK (channel = 'branch' OR branch_id IS NULL);

CREATE INDEX sync_change_channel_idx ON sync_change (tenant_id, channel, seq);
