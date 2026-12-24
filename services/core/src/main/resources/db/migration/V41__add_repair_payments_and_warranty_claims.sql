-- F2-23b and F2-25 (ADR 0138): the balance of a repair delivery is paid in cash, with a card typed in the terminal or by
-- transfer, one append-only row per way of paying; and a warranty claim is a new repair order linked to the one it is the
-- warranty of.

-- A balance paid by card or transfer brings no cash movement, so a movement now only needs a balance.
ALTER TABLE repair_delivery DROP CONSTRAINT repair_delivery_balance_has_its_movement;
ALTER TABLE repair_delivery ADD CONSTRAINT repair_delivery_movement_needs_a_balance CHECK (cash_movement_id IS NULL OR balance_cents > 0);

CREATE TABLE repair_payment
(
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id(),
    id               uuid        NOT NULL,
    op_id            uuid        NOT NULL,
    register_id      uuid        NOT NULL,
    delivery_id      uuid        NOT NULL,
    method           text        NOT NULL CHECK (method IN ('cash', 'card_manual', 'transfer')),
    amount_cents     bigint      NOT NULL CHECK (amount_cents > 0),
    -- The folio of the terminal or the reference of the transfer; never a card number.
    reference        text CHECK (reference IS NULL OR length(reference) BETWEEN 1 AND 60),
    -- The local folio of the card (ADR 0126), from the same counter as the card payments of the sales.
    local_folio      text CHECK (local_folio IS NULL OR local_folio ~ '^[A-Z0-9]{6}[0-9]{7}$'),
    -- The cash_movement.recorded that brought the cash into the drawer; the cash module keeps it (ADR 0001).
    cash_movement_id uuid,
    recorded_at      timestamptz NOT NULL,
    stored_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_payment_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_payment_delivery_fk FOREIGN KEY (tenant_id, delivery_id) REFERENCES repair_delivery (tenant_id, id),
    CONSTRAINT repair_payment_cash_has_its_movement CHECK ((method = 'cash') = (cash_movement_id IS NOT NULL)),
    CONSTRAINT repair_payment_card_has_its_folio CHECK ((method = 'card_manual') = (local_folio IS NOT NULL)),
    CONSTRAINT repair_payment_bank_has_its_reference CHECK ((method = 'cash') = (reference IS NULL))
);

CREATE INDEX repair_payment_delivery_idx ON repair_payment (tenant_id, delivery_id);

ALTER TABLE repair_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_payment FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_payment_isolation ON repair_payment
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

CREATE TRIGGER repair_payment_append_only BEFORE UPDATE OR DELETE ON repair_payment
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON repair_payment FROM pos_app;

-- A warranty claim names the order it is the warranty of, and the owner who opened it when the warranty had run out.
ALTER TABLE repair_order ADD COLUMN warranty_of_order_id uuid;
ALTER TABLE repair_order ADD COLUMN warranty_authorized_by uuid;
ALTER TABLE repair_order ADD CONSTRAINT repair_order_warranty_of_fk
    FOREIGN KEY (tenant_id, warranty_of_order_id) REFERENCES repair_order (tenant_id, id);
ALTER TABLE repair_order ADD CONSTRAINT repair_order_warranty_claim_has_no_deposit
    CHECK (warranty_of_order_id IS NULL OR deposit_cents = 0);
ALTER TABLE repair_order ADD CONSTRAINT repair_order_override_needs_a_claim
    CHECK (warranty_authorized_by IS NULL OR warranty_of_order_id IS NOT NULL);
