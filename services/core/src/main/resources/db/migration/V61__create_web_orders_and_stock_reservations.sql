-- F3-03/F3-04: orders placed on the public storefront and the stock they hold while they wait for payment (ADR 0162).
-- Every table carries tenant_id and forced row-level security. A reservation is not an inventory movement: the ledger
-- stays as it is, and the web subtracts the active reservations from what it offers. Reservations and their releases
-- are append-only; an order only moves forward through its states, guarded by a trigger.

-- How the storefront takes orders, set by the owner next to the rest of the storefront.
ALTER TABLE storefront_setting
    -- How long an order holds its stock while it waits for payment.
    ADD COLUMN reservation_minutes integer NOT NULL DEFAULT 30 CHECK (reservation_minutes BETWEEN 5 AND 1440),
    ADD COLUMN pickup_enabled      boolean NOT NULL DEFAULT true,
    ADD COLUMN delivery_enabled    boolean NOT NULL DEFAULT false,
    ADD COLUMN delivery_fee_cents  bigint  NOT NULL DEFAULT 0 CHECK (delivery_fee_cents BETWEEN 0 AND 10000000),
    -- Where the business delivers, in the owner's words ("Colonia Centro y a 5 km").
    ADD COLUMN delivery_area       text CHECK (delivery_area IS NULL OR length(delivery_area) BETWEEN 1 AND 200),
    ADD CONSTRAINT storefront_setting_some_fulfilment CHECK (pickup_enabled OR delivery_enabled);

CREATE TABLE web_order
(
    tenant_id           uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    id                  uuid        NOT NULL,
    -- The key the panel sent: a retry of the same checkout gets the same order back.
    idempotency_key     uuid        NOT NULL,
    -- A hash of what was asked, so the same key with a different cart is refused instead of replayed.
    request_fingerprint text        NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    status              text        NOT NULL DEFAULT 'awaiting_payment'
        CHECK (status IN ('awaiting_payment', 'paid', 'expired', 'cancelled')),
    fulfilment          text        NOT NULL CHECK (fulfilment IN ('pickup', 'delivery')),
    contact_name        text        NOT NULL CHECK (contact_name = btrim(contact_name) AND length(contact_name) BETWEEN 1 AND 80),
    contact_phone       text        NOT NULL CHECK (contact_phone ~ '^[0-9]{10,15}$'),
    contact_email       text CHECK (contact_email IS NULL OR (length(contact_email) <= 120 AND contact_email ~ '^[^\s@]+@[^\s@]+$')),
    delivery_address    text CHECK (delivery_address IS NULL OR length(delivery_address) BETWEEN 1 AND 300),
    notes               text CHECK (notes IS NULL OR length(notes) <= 500),
    subtotal_cents      bigint      NOT NULL CHECK (subtotal_cents > 0),
    delivery_fee_cents  bigint      NOT NULL CHECK (delivery_fee_cents >= 0),
    total_cents         bigint      NOT NULL,
    -- Who takes the payment (the fake one until F3-05) and its reference once the payment started.
    payment_provider    text        NOT NULL CHECK (length(payment_provider) BETWEEN 1 AND 40),
    payment_reference   text CHECK (payment_reference IS NULL OR length(payment_reference) BETWEEN 1 AND 200),
    payment_url         text CHECK (payment_url IS NULL OR (payment_url ~ '^https://[^\s"''<>]+$' AND length(payment_url) <= 500)),
    placed_at           timestamptz NOT NULL,
    expires_at          timestamptz NOT NULL,
    paid_at             timestamptz,
    closed_at           timestamptz,
    cancelled_by        uuid,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT web_order_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT web_order_idempotency_unique UNIQUE (tenant_id, idempotency_key),
    CONSTRAINT web_order_total CHECK (total_cents = subtotal_cents + delivery_fee_cents),
    CONSTRAINT web_order_delivery_address CHECK (fulfilment = 'pickup' OR delivery_address IS NOT NULL),
    CONSTRAINT web_order_expiry_after_placement CHECK (expires_at > placed_at),
    CONSTRAINT web_order_paid_has_date CHECK (status <> 'paid' OR paid_at IS NOT NULL),
    CONSTRAINT web_order_closed_has_date CHECK (status NOT IN ('expired', 'cancelled') OR closed_at IS NOT NULL)
);

CREATE INDEX web_order_due_idx ON web_order (tenant_id, expires_at) WHERE status = 'awaiting_payment';
CREATE INDEX web_order_placed_idx ON web_order (tenant_id, placed_at DESC);

-- What was ordered, with the name, unit and price copied from the catalog at that moment. Never changes.
CREATE TABLE web_order_line
(
    tenant_id        uuid   NOT NULL DEFAULT current_tenant_id(),
    id               uuid   NOT NULL,
    order_id         uuid   NOT NULL,
    position         smallint NOT NULL CHECK (position BETWEEN 1 AND 100),
    product_id       uuid   NOT NULL,
    product_name     text   NOT NULL CHECK (length(product_name) BETWEEN 1 AND 200),
    unit             text   NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
    -- Price with VAT per base unit in ten-thousandths of a peso (ADR 0011), the same integer as the register.
    unit_price_e4    bigint NOT NULL CHECK (unit_price_e4 > 0),
    -- Thousandths of the base unit; pieces are whole.
    quantity_milli   bigint NOT NULL CHECK (quantity_milli > 0 AND (unit <> 'piece' OR quantity_milli % 1000 = 0)),
    line_total_cents bigint NOT NULL CHECK (line_total_cents >= 0),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT web_order_line_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT web_order_line_position_unique UNIQUE (tenant_id, order_id, position),
    CONSTRAINT web_order_line_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES web_order (tenant_id, id),
    CONSTRAINT web_order_line_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

-- Stock held for an order line until it expires or is released. Active means: not released and either the order is
-- paid (the sale of F3-06 takes it over) or it is still awaiting payment before expires_at.
CREATE TABLE stock_reservation
(
    tenant_id      uuid        NOT NULL DEFAULT current_tenant_id(),
    id             uuid        NOT NULL,
    order_id       uuid        NOT NULL,
    line_id        uuid        NOT NULL,
    product_id     uuid        NOT NULL,
    quantity_milli bigint      NOT NULL CHECK (quantity_milli > 0),
    expires_at     timestamptz NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT stock_reservation_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT stock_reservation_line_unique UNIQUE (tenant_id, line_id),
    CONSTRAINT stock_reservation_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES web_order (tenant_id, id),
    CONSTRAINT stock_reservation_line_fk FOREIGN KEY (tenant_id, line_id) REFERENCES web_order_line (tenant_id, id),
    CONSTRAINT stock_reservation_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX stock_reservation_product_idx ON stock_reservation (tenant_id, product_id);
CREATE INDEX stock_reservation_order_idx ON stock_reservation (tenant_id, order_id);

-- The end of a reservation. One per reservation, so releasing twice (two sweeps at once) changes nothing.
-- 'fulfilled' is for F3-06: the sale of a paid order is now in the ledger and the reservation is no longer needed.
CREATE TABLE stock_reservation_release
(
    tenant_id      uuid        NOT NULL DEFAULT current_tenant_id(),
    reservation_id uuid        NOT NULL,
    reason         text        NOT NULL CHECK (reason IN ('expired', 'cancelled', 'fulfilled')),
    released_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, reservation_id),
    CONSTRAINT stock_reservation_release_fk FOREIGN KEY (tenant_id, reservation_id) REFERENCES stock_reservation (tenant_id, id)
);

-- Row-level security, append-only protection and privileges -----------------------------------------------------

DO
$$
    DECLARE
        order_table text;
    BEGIN
        FOREACH order_table IN ARRAY ARRAY ['web_order', 'web_order_line', 'stock_reservation', 'stock_reservation_release']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', order_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', order_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               order_table || '_isolation', order_table);
            END LOOP;
        FOREACH order_table IN ARRAY ARRAY ['web_order_line', 'stock_reservation', 'stock_reservation_release']
            LOOP
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               order_table || '_append_only', order_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', order_table);
            END LOOP;
    END
$$;

REVOKE DELETE, TRUNCATE ON web_order FROM pos_app;

-- An order only moves forward: awaiting_payment to paid, expired or cancelled, and nothing it was placed with changes.
-- The payment reference and address are written once. F3-06 extends this function when a paid order becomes a sale.
CREATE FUNCTION web_order_guard_change() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF (NEW.tenant_id, NEW.id, NEW.idempotency_key, NEW.request_fingerprint, NEW.fulfilment, NEW.contact_name,
        NEW.contact_phone, NEW.contact_email, NEW.delivery_address, NEW.notes, NEW.subtotal_cents, NEW.delivery_fee_cents,
        NEW.total_cents, NEW.payment_provider, NEW.placed_at, NEW.expires_at)
        IS DISTINCT FROM
       (OLD.tenant_id, OLD.id, OLD.idempotency_key, OLD.request_fingerprint, OLD.fulfilment, OLD.contact_name,
        OLD.contact_phone, OLD.contact_email, OLD.delivery_address, OLD.notes, OLD.subtotal_cents, OLD.delivery_fee_cents,
        OLD.total_cents, OLD.payment_provider, OLD.placed_at, OLD.expires_at) THEN
        RAISE EXCEPTION 'A web order keeps what it was placed with' USING ERRCODE = 'check_violation';
    END IF;
    IF (OLD.payment_reference IS NOT NULL AND NEW.payment_reference IS DISTINCT FROM OLD.payment_reference)
        OR (OLD.payment_url IS NOT NULL AND NEW.payment_url IS DISTINCT FROM OLD.payment_url) THEN
        RAISE EXCEPTION 'The payment of a web order is written once' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status
        AND NOT (OLD.status = 'awaiting_payment' AND NEW.status IN ('paid', 'expired', 'cancelled')) THEN
        RAISE EXCEPTION 'A web order cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER web_order_guard BEFORE UPDATE ON web_order FOR EACH ROW EXECUTE FUNCTION web_order_guard_change();

-- With no business pinned and app.web_order_expiry_scan set, the sweep sees the orders whose reservation is due, so
-- it learns which businesses have work; it then pins each business and expires them under the usual isolation. It
-- never allows a write (same idea as V58).
CREATE POLICY web_order_expiry_scan ON web_order
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND current_setting('app.web_order_expiry_scan', true) = 'on'
        AND status = 'awaiting_payment'
        AND expires_at <= now());
