-- F2-14: what each receipt leaves owed to its supplier and the payments against it (ADR 0092). Both are documents of only
-- adding: a balance is the payable minus its payments, never a column that changes.

CREATE TABLE supplier_payable
(
    tenant_id    uuid        NOT NULL DEFAULT current_tenant_id(),
    -- One payable per receipt.
    receipt_id   uuid        NOT NULL,
    op_id        uuid        NOT NULL,
    supplier_id  uuid        NOT NULL,
    -- The goods with VAT, worked out by the register line by line.
    amount_cents bigint      NOT NULL CHECK (amount_cents >= 0),
    received_day date        NOT NULL,
    due_day      date        NOT NULL,
    stored_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, receipt_id),
    CONSTRAINT supplier_payable_due_after_received CHECK (due_day >= received_day),
    CONSTRAINT supplier_payable_receipt_fk FOREIGN KEY (tenant_id, receipt_id) REFERENCES purchase_receipt (tenant_id, id),
    CONSTRAINT supplier_payable_supplier_fk FOREIGN KEY (tenant_id, supplier_id) REFERENCES supplier (tenant_id, id)
);

CREATE INDEX supplier_payable_supplier_idx ON supplier_payable (tenant_id, supplier_id, due_day);

CREATE TABLE supplier_payment
(
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id(),
    id               uuid        NOT NULL,
    op_id            uuid        NOT NULL,
    register_id      uuid        NOT NULL,
    receipt_id       uuid        NOT NULL,
    supplier_id      uuid        NOT NULL,
    amount_cents     bigint      NOT NULL CHECK (amount_cents > 0),
    method           text        NOT NULL CHECK (method IN ('cash', 'transfer')),
    reference        text CHECK (reference IS NULL OR length(reference) BETWEEN 1 AND 60),
    -- The cash_movement.recorded of the drawer that the cash left; the cash module keeps it, so no foreign key (ADR 0001).
    cash_movement_id uuid,
    paid_by          uuid        NOT NULL,
    authorized_by    uuid        NOT NULL,
    paid_at          timestamptz NOT NULL,
    stored_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT supplier_payment_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT supplier_payment_cash_has_its_movement CHECK ((method = 'cash') = (cash_movement_id IS NOT NULL)),
    CONSTRAINT supplier_payment_payable_fk FOREIGN KEY (tenant_id, receipt_id) REFERENCES supplier_payable (tenant_id, receipt_id)
);

CREATE INDEX supplier_payment_receipt_idx ON supplier_payment (tenant_id, receipt_id);

ALTER TABLE supplier_payable ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_payable FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_payable_isolation ON supplier_payable
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE supplier_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_payment FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_payment_isolation ON supplier_payment
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- What is owed and what was paid are documents: never edited, never removed.
CREATE TRIGGER supplier_payable_append_only BEFORE UPDATE OR DELETE ON supplier_payable
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER supplier_payment_append_only BEFORE UPDATE OR DELETE ON supplier_payment
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_payable, supplier_payment FROM pos_app;
