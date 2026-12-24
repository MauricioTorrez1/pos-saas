-- F2-22 and F2-23 (ADR 0135): the spare parts that go into a repaired device and the delivery of the device, with what was
-- charged and its warranty. Both tables only add rows. A part also writes a 'repair_part' movement of the stock ledger, so
-- the stock and the valuation follow it with nothing else to change; a part put back is another row with a negative
-- quantity, and its movement puts the stock back.

ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_type_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_type_check CHECK (type IN ('adjustment', 'waste', 'repair_part'));

CREATE TABLE repair_part
(
    tenant_id      uuid        NOT NULL DEFAULT current_tenant_id(),
    -- The same id as its stock_movement, which is how one points to the other.
    id             uuid        NOT NULL,
    op_id          uuid        NOT NULL,
    register_id    uuid        NOT NULL,
    order_id       uuid        NOT NULL,
    -- The catalog keeps the product, so no foreign key, as in stock_movement.
    product_id     uuid        NOT NULL,
    product_name   text        NOT NULL CHECK (length(product_name) BETWEEN 1 AND 500),
    unit           text        NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
    -- Positive when it went into the device, negative when it went back to the shelf.
    quantity_milli bigint      NOT NULL CHECK (quantity_milli <> 0),
    -- The sale price the product had, with VAT, only a reference for the charge.
    unit_price_e4  bigint      NOT NULL CHECK (unit_price_e4 >= 0),
    used_by        uuid        NOT NULL,
    used_at        timestamptz NOT NULL,
    stored_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_part_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_part_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);

CREATE INDEX repair_part_order_idx ON repair_part (tenant_id, order_id);

CREATE TABLE repair_delivery
(
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id(),
    id               uuid        NOT NULL,
    op_id            uuid        NOT NULL,
    register_id      uuid        NOT NULL,
    order_id         uuid        NOT NULL,
    -- The change of state to 'delivered' that this delivery belongs to.
    change_id        uuid        NOT NULL,
    total_cents      bigint      NOT NULL CHECK (total_cents >= 0),
    deposit_cents    bigint      NOT NULL CHECK (deposit_cents >= 0),
    balance_cents    bigint      NOT NULL CHECK (balance_cents >= 0),
    -- The cash_movement.recorded that brought the balance into the drawer; the cash module keeps it (ADR 0001).
    cash_movement_id uuid,
    warranty_days    integer     NOT NULL CHECK (warranty_days BETWEEN 0 AND 365),
    -- The last day the warranty covers, in the local time of the register.
    warranty_until   date,
    delivered_by     uuid        NOT NULL,
    delivered_at     timestamptz NOT NULL,
    stored_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_delivery_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_delivery_once_per_order UNIQUE (tenant_id, order_id),
    CONSTRAINT repair_delivery_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
    CONSTRAINT repair_delivery_change_fk FOREIGN KEY (tenant_id, change_id) REFERENCES repair_status_change (tenant_id, id),
    CONSTRAINT repair_delivery_balance_is_total_less_deposit CHECK (balance_cents = total_cents - deposit_cents),
    CONSTRAINT repair_delivery_balance_has_its_movement CHECK ((balance_cents > 0) = (cash_movement_id IS NOT NULL)),
    CONSTRAINT repair_delivery_warranty_has_its_day CHECK ((warranty_days > 0) = (warranty_until IS NOT NULL))
);

ALTER TABLE repair_part ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_part FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_part_isolation ON repair_part
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE repair_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_delivery_isolation ON repair_delivery
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- A part used and a delivery are records: never edited, never removed.
CREATE TRIGGER repair_part_append_only BEFORE UPDATE OR DELETE ON repair_part
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER repair_delivery_append_only BEFORE UPDATE OR DELETE ON repair_delivery
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON repair_part, repair_delivery FROM pos_app;
