-- F2-13: the goods a register received against a sent order (ADR 0090). A receipt is a document of only adding; a partial
-- delivery is one receipt and the rest comes in another. Each line also enters stock_receipt through the inventory module,
-- which is where the stock and the average cost of the core come from.

CREATE TABLE purchase_receipt
(
    tenant_id               uuid        NOT NULL DEFAULT current_tenant_id(),
    id                      uuid        NOT NULL,
    op_id                   uuid        NOT NULL,
    register_id             uuid        NOT NULL,
    folio                   integer     NOT NULL CHECK (folio >= 1),
    order_id                uuid        NOT NULL,
    supplier_id             uuid        NOT NULL,
    -- The invoice or delivery note that came with the goods, when it was typed.
    document_folio          text CHECK (document_folio IS NULL OR length(document_folio) BETWEEN 1 AND 40),
    -- What that document says before VAT, to compare with total_cents.
    document_subtotal_cents bigint CHECK (document_subtotal_cents IS NULL OR document_subtotal_cents >= 0),
    total_cents             bigint      NOT NULL CHECK (total_cents >= 0),
    received_by             uuid        NOT NULL,
    authorized_by           uuid        NOT NULL,
    received_at             timestamptz NOT NULL,
    stored_at               timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT purchase_receipt_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT purchase_receipt_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
    CONSTRAINT purchase_receipt_supplier_fk FOREIGN KEY (tenant_id, supplier_id) REFERENCES supplier (tenant_id, id),
    -- The folio is per register, like the orders.
    CONSTRAINT purchase_receipt_folio_unique UNIQUE (tenant_id, register_id, folio)
);

CREATE INDEX purchase_receipt_order_idx ON purchase_receipt (tenant_id, order_id);

CREATE TABLE purchase_receipt_line
(
    tenant_id         uuid    NOT NULL DEFAULT current_tenant_id(),
    -- Also the op_id of its entry in stock_receipt.
    id                uuid    NOT NULL,
    receipt_id        uuid    NOT NULL,
    order_line_number integer NOT NULL CHECK (order_line_number >= 1),
    product_id        uuid    NOT NULL,
    description       text    NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
    unit              text    NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
    quantity_milli    bigint  NOT NULL CHECK (quantity_milli BETWEEN 1 AND 100000000),
    unit_cost_e6      bigint  NOT NULL CHECK (unit_cost_e6 >= 0),
    line_total_cents  bigint  NOT NULL CHECK (line_total_cents >= 0),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT purchase_receipt_line_once_per_order_line UNIQUE (tenant_id, receipt_id, order_line_number),
    CONSTRAINT purchase_receipt_line_receipt_fk FOREIGN KEY (tenant_id, receipt_id) REFERENCES purchase_receipt (tenant_id, id)
);

ALTER TABLE purchase_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_receipt_isolation ON purchase_receipt
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE purchase_receipt_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt_line FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_receipt_line_isolation ON purchase_receipt_line
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- A receipt is a document: never edited, never removed.
CREATE TRIGGER purchase_receipt_append_only BEFORE UPDATE OR DELETE ON purchase_receipt
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER purchase_receipt_line_append_only BEFORE UPDATE OR DELETE ON purchase_receipt_line
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON purchase_receipt, purchase_receipt_line FROM pos_app;
