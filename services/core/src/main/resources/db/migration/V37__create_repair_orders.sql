-- F2-17 and F2-19: the repair orders that the registers receive and the changes of their state (ADR 0129). Both tables only
-- add rows: the state of an order is the target of its last change, or 'received' while it has none.

CREATE TABLE repair_order
(
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id(),
    id               uuid        NOT NULL,
    op_id            uuid        NOT NULL,
    register_id      uuid        NOT NULL,
    -- TLAP-RC1-00001: the prefix of the business, R for the repair series, the register and its counter.
    folio            text        NOT NULL CHECK (folio ~ '^[A-Z0-9]{4}-R[A-Z0-9]{2}-[0-9]{5}$'),
    -- A registered customer when the register attached one (F2-04); the customers module keeps it, so no foreign key.
    customer_id      uuid,
    customer_name    text        NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 120),
    customer_phone   text        NOT NULL CHECK (customer_phone ~ '^[0-9]{10,15}$'),
    device           text        NOT NULL CHECK (length(device) BETWEEN 1 AND 120),
    serial_number    text CHECK (serial_number IS NULL OR length(serial_number) BETWEEN 1 AND 60),
    accessories      text CHECK (accessories IS NULL OR length(accessories) BETWEEN 1 AND 200),
    reported_fault   text        NOT NULL CHECK (length(reported_fault) BETWEEN 1 AND 500),
    condition        text CHECK (condition IS NULL OR length(condition) BETWEEN 1 AND 500),
    estimate_cents   bigint CHECK (estimate_cents IS NULL OR estimate_cents >= 0),
    deposit_cents    bigint      NOT NULL CHECK (deposit_cents >= 0),
    -- The cash_movement.recorded that brought the deposit into the drawer; the cash module keeps it (ADR 0001).
    cash_movement_id uuid,
    received_by      uuid        NOT NULL,
    received_at      timestamptz NOT NULL,
    stored_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_order_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_order_folio_unique UNIQUE (tenant_id, folio),
    CONSTRAINT repair_order_deposit_has_its_movement CHECK ((deposit_cents > 0) = (cash_movement_id IS NOT NULL)),
    CONSTRAINT repair_order_deposit_within_estimate CHECK (estimate_cents IS NULL OR deposit_cents <= estimate_cents)
);

CREATE INDEX repair_order_phone_idx ON repair_order (tenant_id, customer_phone);

CREATE TABLE repair_status_change
(
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id(),
    id               uuid        NOT NULL,
    op_id            uuid        NOT NULL,
    register_id      uuid        NOT NULL,
    order_id         uuid        NOT NULL,
    -- The position of the change in its order, from 1; the unique key keeps two changes from claiming the same step.
    step             integer     NOT NULL CHECK (step >= 1),
    from_status      text        NOT NULL,
    to_status        text        NOT NULL,
    estimate_cents   bigint CHECK (estimate_cents IS NULL OR estimate_cents >= 0),
    note             text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    cash_movement_id uuid,
    changed_by       uuid        NOT NULL,
    authorized_by    uuid,
    changed_at       timestamptz NOT NULL,
    stored_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_status_change_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_status_change_step_unique UNIQUE (tenant_id, order_id, step),
    CONSTRAINT repair_status_change_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
    CONSTRAINT repair_status_change_known_states CHECK (
        from_status IN ('received', 'diagnosing', 'quoted', 'in_repair', 'waiting_part', 'ready')
        AND to_status IN ('diagnosing', 'quoted', 'in_repair', 'waiting_part', 'ready', 'delivered', 'returned', 'cancelled')),
    CONSTRAINT repair_status_change_quote_has_estimate CHECK ((to_status = 'quoted') = (estimate_cents IS NOT NULL)),
    CONSTRAINT repair_status_change_only_cancel_moves_cash CHECK (cash_movement_id IS NULL OR to_status = 'cancelled')
);

ALTER TABLE repair_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_order FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_order_isolation ON repair_order
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE repair_status_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_status_change FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_status_change_isolation ON repair_status_change
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- What was received and every change of state are records: never edited, never removed.
CREATE TRIGGER repair_order_append_only BEFORE UPDATE OR DELETE ON repair_order
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER repair_status_change_append_only BEFORE UPDATE OR DELETE ON repair_status_change
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON repair_order, repair_status_change FROM pos_app;
