-- F2-09 and F2-10: credit for customers and the ledger of what they owe (ADR 0095).
-- The balance of a customer is never stored: it is the sum of an append-only ledger, so entries written by several
-- registers, even offline, merge without conflicts. A charge adds what a sale left on credit, a payment and a refund
-- subtract.

-- What a customer may owe, in cents. 0 means no credit. Only the owner changes it.
ALTER TABLE customer ADD COLUMN credit_limit_cents bigint NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0);

-- account is a part of a sale left on the customer's credit; layaway is the money a layaway collected before the pickup.
-- Neither counts in a cut: no money came in when the sale was made.
ALTER TABLE sale_payment DROP CONSTRAINT sale_payment_method_check;
ALTER TABLE sale_payment ADD CONSTRAINT sale_payment_method_check
    CHECK (method IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway'));
ALTER TABLE sale_return_refund DROP CONSTRAINT sale_return_refund_method_check;
ALTER TABLE sale_return_refund ADD CONSTRAINT sale_return_refund_method_check
    CHECK (method IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway'));

CREATE TABLE account_entry
(
    tenant_id       uuid        NOT NULL DEFAULT current_tenant_id(),
    -- The id of what made it: the sale payment of a charge, the refund of a return, or the payment on account itself.
    id              uuid        NOT NULL,
    customer_id     uuid        NOT NULL,
    kind            text        NOT NULL CHECK (kind IN ('charge', 'payment', 'refund')),
    amount_cents    bigint      NOT NULL CHECK (amount_cents >= 1),
    occurred_at     timestamptz NOT NULL,
    sale_id         uuid,
    -- How a payment came in; charges and refunds move no money.
    method          text CHECK (method IN ('cash', 'transfer', 'card_manual')),
    reference       text CHECK (reference IS NULL OR length(reference) <= 100),
    cash_session_id uuid,
    recorded_by     uuid,
    received_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT account_entry_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT account_entry_payment_has_method CHECK ((kind = 'payment') = (method IS NOT NULL)),
    CONSTRAINT account_entry_sale_has_sale CHECK (kind = 'payment' OR sale_id IS NOT NULL)
);

-- The statement reads a customer by date; the aging reads every customer with entries.
CREATE INDEX account_entry_customer_idx ON account_entry (tenant_id, customer_id, occurred_at, id);

ALTER TABLE account_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY account_entry_isolation ON account_entry
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- The ledger is append-only: a mistake is corrected with another entry, never by editing one.
REVOKE UPDATE, DELETE, TRUNCATE ON account_entry FROM pos_app;
