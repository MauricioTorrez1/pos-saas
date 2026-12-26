-- F4-16, F4-17, F4-20: controlled products, opt-in per product (ADR 0147).
--
-- A product is followed as a quantity, like every product of the hardware store, by lot and expiry, or one piece at a
-- time by serial number; and it may ask the cashier to confirm the age of the buyer. Every product starts as a plain
-- quantity, so nothing changes for the products nobody turns on.
--
-- Like sale_line, the lots and serials do not reference product: a sale is never sent to quarantine because of its lots.
--
-- The inventory stays the immutable ledger of stock_movement: the stock of a product is still the sum of its movements.
-- The lots and the serials are sub-ledgers next to it. A lot's balance is the sum of its movements; a serial's state is
-- its last movement. The stock that is in no lot is the product's stock minus what its lots hold.

ALTER TABLE product
    ADD COLUMN stock_tracking text NOT NULL DEFAULT 'none'
        CONSTRAINT product_stock_tracking_known CHECK (stock_tracking IN ('none', 'lot', 'serial')),
    ADD COLUMN age_restricted boolean NOT NULL DEFAULT false,
    -- One serial is one piece: a product sold by the meter or the kilo cannot carry one.
    ADD CONSTRAINT product_serial_needs_pieces CHECK (stock_tracking <> 'serial' OR unit = 'piece');

-- Each change of the controls a register sent, once (changeId), with who asked and who authorized it.
CREATE TABLE product_controls_change
(
    tenant_id      uuid        NOT NULL DEFAULT current_tenant_id(),
    id             uuid        NOT NULL,
    op_id          uuid        NOT NULL,
    product_id     uuid        NOT NULL,
    stock_tracking text        NOT NULL CHECK (stock_tracking IN ('none', 'lot', 'serial')),
    age_restricted boolean     NOT NULL,
    changed_by     uuid        NOT NULL,
    authorized_by  uuid        NOT NULL,
    occurred_at    timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_controls_change_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX product_controls_change_product_idx ON product_controls_change (tenant_id, product_id, occurred_at);

-- A lot of a product. The core knows a lot by product and code, so two registers that name the same code reach the same
-- lot; its id is the one the first register gave it.
CREATE TABLE stock_lot
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id(),
    id         uuid        NOT NULL,
    product_id uuid        NOT NULL,
    code       text        NOT NULL CHECK (length(code) BETWEEN 1 AND 40 AND code = upper(btrim(code))),
    -- NULL when the label has no expiry.
    expires_on date,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT stock_lot_code_unique UNIQUE (tenant_id, product_id, code)
);

CREATE INDEX stock_lot_expiry_idx ON stock_lot (tenant_id, expires_on);

-- What went into and out of each lot. source and source_id name the line of the sale, return, receipt, registration or
-- write-off, so the same line never moves a lot twice.
CREATE TABLE stock_lot_movement
(
    tenant_id      uuid        NOT NULL DEFAULT current_tenant_id(),
    id             uuid        NOT NULL DEFAULT uuid_v7(),
    lot_id         uuid        NOT NULL,
    product_id     uuid        NOT NULL,
    kind           text        NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return', 'write_off')),
    quantity_milli bigint      NOT NULL CHECK (quantity_milli <> 0),
    source         text        NOT NULL CHECK (source IN ('sale_line', 'return_line', 'receipt_line', 'registration', 'adjustment')),
    source_id      uuid        NOT NULL,
    op_id          uuid        NOT NULL,
    occurred_at    timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT stock_lot_movement_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT stock_lot_movement_once_per_source UNIQUE (tenant_id, source, source_id, lot_id),
    -- What comes in is positive and what goes out is negative.
    CONSTRAINT stock_lot_movement_sign CHECK ((kind IN ('receipt', 'registration', 'return')) = (quantity_milli > 0)),
    CONSTRAINT stock_lot_movement_lot_fk FOREIGN KEY (tenant_id, lot_id) REFERENCES stock_lot (tenant_id, id)
);

CREATE INDEX stock_lot_movement_lot_idx ON stock_lot_movement (tenant_id, lot_id);
CREATE INDEX stock_lot_movement_product_idx ON stock_lot_movement (tenant_id, product_id);

-- A serial number, unique in the business: the same piece cannot be in the store twice.
CREATE TABLE product_serial
(
    tenant_id     uuid        NOT NULL DEFAULT current_tenant_id(),
    id            uuid        NOT NULL DEFAULT uuid_v7(),
    product_id    uuid        NOT NULL,
    serial_number text        NOT NULL CHECK (length(serial_number) BETWEEN 1 AND 60 AND serial_number = upper(btrim(serial_number))),
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_serial_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT product_serial_number_unique UNIQUE (tenant_id, serial_number)
);

CREATE INDEX product_serial_product_idx ON product_serial (tenant_id, product_id);

-- Where each serial came from and went: purchase, sale, return. It links a sale to the warranty and the repair.
CREATE TABLE serial_movement
(
    tenant_id   uuid        NOT NULL DEFAULT current_tenant_id(),
    id          uuid        NOT NULL DEFAULT uuid_v7(),
    serial_id   uuid        NOT NULL,
    kind        text        NOT NULL CHECK (kind IN ('receipt', 'registration', 'sale', 'return')),
    source      text        NOT NULL CHECK (source IN ('sale_line', 'return_line', 'receipt_line', 'registration')),
    source_id   uuid        NOT NULL,
    op_id       uuid        NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT serial_movement_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT serial_movement_once_per_source UNIQUE (tenant_id, source, source_id, serial_id),
    CONSTRAINT serial_movement_serial_fk FOREIGN KEY (tenant_id, serial_id) REFERENCES product_serial (tenant_id, id)
);

CREATE INDEX serial_movement_serial_idx ON serial_movement (tenant_id, serial_id, occurred_at);

-- The cashier confirmed the buyer of a sale with a product for adults is of age: one per sale, never per line.
CREATE TABLE sale_age_check
(
    tenant_id    uuid        NOT NULL DEFAULT current_tenant_id(),
    sale_id      uuid        NOT NULL,
    confirmed_by uuid        NOT NULL,
    confirmed_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, sale_id),
    CONSTRAINT sale_age_check_sale_fk FOREIGN KEY (tenant_id, sale_id) REFERENCES sale (tenant_id, id)
);

-- Row-level security and append-only protection, as for the other ledgers (V5, V44).
DO
$$
    DECLARE
        record_table text;
    BEGIN
        FOREACH record_table IN ARRAY ARRAY ['product_controls_change', 'stock_lot', 'stock_lot_movement', 'product_serial',
            'serial_movement', 'sale_age_check']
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
