-- F2-06: the points ledger of the tradesmen club (ADR 0099).
-- The register computes the points: what a paid sale earns, what a return takes back, what a member redeems as a payment
-- and what expires. The core keeps every movement once and relays it to the other registers, so every register adds up
-- the same balance. The balance is never stored: it is the sum of the points of a customer.

-- points is the part of a sale a member paid with club points. It never counts in a cut: no money came in.
ALTER TABLE sale_payment DROP CONSTRAINT sale_payment_method_check;
ALTER TABLE sale_payment ADD CONSTRAINT sale_payment_method_check
    CHECK (method IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway', 'points'));
ALTER TABLE sale_return_refund DROP CONSTRAINT sale_return_refund_method_check;
ALTER TABLE sale_return_refund ADD CONSTRAINT sale_return_refund_method_check
    CHECK (method IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway', 'points'));

CREATE TABLE loyalty_entry
(
    tenant_id          uuid        NOT NULL DEFAULT current_tenant_id(),
    id                 uuid        NOT NULL,
    customer_id        uuid        NOT NULL,
    kind               text        NOT NULL CHECK (kind IN ('earn', 'reverse', 'redeem', 'restore', 'expire')),
    points             bigint      NOT NULL CHECK (points <> 0),
    occurred_at        timestamptz NOT NULL,
    -- When the points of an earn or a restore expire; null when the owner keeps them forever.
    expires_at         timestamptz,
    -- The earn or restore whose leftover points an expire takes.
    lot_id             uuid,
    sale_id            uuid,
    return_id          uuid,
    account_payment_id uuid,
    -- What one point was worth when it was redeemed, so a return gives back the same points.
    value_cents        bigint CHECK (value_cents IS NULL OR value_cents > 0),
    received_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT loyalty_entry_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT loyalty_entry_sign_of_kind CHECK ((kind IN ('earn', 'restore')) = (points > 0)),
    CONSTRAINT loyalty_entry_only_lots_expire CHECK (expires_at IS NULL OR kind IN ('earn', 'restore')),
    CONSTRAINT loyalty_entry_expire_names_lot CHECK ((kind = 'expire') = (lot_id IS NOT NULL)),
    CONSTRAINT loyalty_entry_value_of_redeem CHECK ((kind IN ('redeem', 'restore')) = (value_cents IS NOT NULL)),
    CONSTRAINT loyalty_entry_earn_has_cause CHECK (kind <> 'earn' OR (sale_id IS NULL) <> (account_payment_id IS NULL)),
    CONSTRAINT loyalty_entry_sale_of_kind CHECK (kind NOT IN ('reverse', 'redeem', 'restore') OR sale_id IS NOT NULL),
    CONSTRAINT loyalty_entry_return_of_kind CHECK (kind NOT IN ('reverse', 'restore') OR return_id IS NOT NULL)
);

CREATE INDEX loyalty_entry_customer_idx ON loyalty_entry (tenant_id, customer_id, occurred_at, id);
-- A lot expires once, a sale earns and redeems once, and a payment on account earns once, whichever register wrote it.
CREATE UNIQUE INDEX loyalty_entry_expires_once ON loyalty_entry (tenant_id, lot_id) WHERE kind = 'expire';
CREATE UNIQUE INDEX loyalty_entry_sale_earns_once ON loyalty_entry (tenant_id, sale_id) WHERE kind = 'earn' AND sale_id IS NOT NULL;
CREATE UNIQUE INDEX loyalty_entry_sale_redeems_once ON loyalty_entry (tenant_id, sale_id) WHERE kind = 'redeem';
CREATE UNIQUE INDEX loyalty_entry_payment_earns_once ON loyalty_entry (tenant_id, account_payment_id) WHERE account_payment_id IS NOT NULL;

ALTER TABLE loyalty_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_entry_isolation ON loyalty_entry
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- The ledger is append-only: a mistake is corrected with another movement, never by editing one.
REVOKE UPDATE, DELETE, TRUNCATE ON loyalty_entry FROM pos_app;
