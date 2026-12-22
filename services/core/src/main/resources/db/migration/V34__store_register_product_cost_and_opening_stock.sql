-- The core stores what product.created and product.updated already carry (ADR 0121): the cost the owner typed in
-- the register and the stock a product starts with. The stock is never a column: it enters the ledger as an
-- opening_balance entry of stock_receipt, and the stock is always computed from the ledger.

-- The cost of one base unit before VAT, in millionths of a peso (ADR 0011). Null while nobody typed one: a missing
-- cost is never zero.
ALTER TABLE product
    ADD COLUMN unit_cost_e6 bigint CHECK (unit_cost_e6 IS NULL OR unit_cost_e6 BETWEEN 0 AND 1000000000000);

-- Every cost the product had, only added to, so a margin of last month can be told with the cost of last month.
CREATE TABLE product_cost_history
(
    tenant_id             uuid        NOT NULL DEFAULT current_tenant_id(),
    id                    uuid        NOT NULL,
    -- The operation of the register that brought the cost: one operation changes the cost at most once.
    op_id                 uuid        NOT NULL,
    product_id            uuid        NOT NULL,
    -- Null for the cost a product is created with, and for a cost that was not known before.
    previous_unit_cost_e6 bigint CHECK (previous_unit_cost_e6 IS NULL OR previous_unit_cost_e6 >= 0),
    -- Null when the owner cleared the cost.
    new_unit_cost_e6      bigint CHECK (new_unit_cost_e6 IS NULL OR new_unit_cost_e6 >= 0),
    changed_by            uuid        NOT NULL,
    -- When the owner changed it in the register; the order of the history is this moment and then the id.
    occurred_at           timestamptz NOT NULL,
    received_at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_cost_history_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT product_cost_history_op_unique UNIQUE (tenant_id, op_id),
    CONSTRAINT product_cost_history_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX product_cost_history_product_idx ON product_cost_history (tenant_id, product_id, occurred_at DESC, id DESC);

-- The edits of a product that registers upload (product.updated, ADR 0058). The changeId of the register is the key:
-- one edit is applied once, even if it arrives again under another operation.
CREATE TABLE product_register_change
(
    tenant_id     uuid        NOT NULL DEFAULT current_tenant_id(),
    id            uuid        NOT NULL,
    op_id         uuid        NOT NULL,
    product_id    uuid        NOT NULL,
    changed_by    uuid        NOT NULL,
    authorized_by uuid        NOT NULL,
    -- RF-022: a previous value the register sent is not the one the core held. The edit is applied anyway, because
    -- the register is the one that sells, and the fields that disagreed are kept for the review of E1-19.
    discrepancies text[]      NOT NULL DEFAULT '{}',
    occurred_at   timestamptz NOT NULL,
    received_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_register_change_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT product_register_change_op_unique UNIQUE (tenant_id, op_id),
    CONSTRAINT product_register_change_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

DO
$$
    DECLARE
        ledger_table text;
    BEGIN
        FOREACH ledger_table IN ARRAY ARRAY ['product_cost_history', 'product_register_change']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', ledger_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', ledger_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               ledger_table || '_isolation', ledger_table);
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               ledger_table || '_append_only', ledger_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', ledger_table);
            END LOOP;
    END
$$;

-- An opening balance typed without a cost is still stock: the ledger values it at the average it has (ADR 0049),
-- and with no average it stays without cost, never at zero. A purchase always has its cost.
ALTER TABLE stock_receipt
    ALTER COLUMN unit_cost_e6 DROP NOT NULL,
    ADD CONSTRAINT stock_receipt_purchase_has_a_cost CHECK (unit_cost_e6 IS NOT NULL OR source = 'opening_balance');

-- The analytics role reads the cost history too (ADR 0119): the margin of a day uses the cost of that day.
-- product_register_change stays out: analytics needs no edits, only their cost.
GRANT SELECT ON product_cost_history TO pos_analytics;
