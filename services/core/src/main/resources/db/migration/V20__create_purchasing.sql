-- F2-11 and F2-12: the suppliers, the codes they give to the products, the orders the register sent and the reorder
-- levels, as the register uploads them (ADR 0059, ADR 0088). The register is where they are born and where the
-- suggestion is calculated, because it works with no internet; the core keeps them for the owner panel, for other
-- registers and for the reception and the accounts payable of F2-13 and F2-14.

-- A supplier is the whole state its register sent, so the copy with the highest revision wins. It is given up with
-- is_active false and never deleted, because the orders already sent point at it.
CREATE TABLE supplier
(
    tenant_id          uuid        NOT NULL DEFAULT current_tenant_id(),
    id                 uuid        NOT NULL,
    name               text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100 AND name ~ '\S'),
    contact            text CHECK (contact IS NULL OR length(contact) BETWEEN 1 AND 500),
    notes              text CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 500),
    is_active          boolean     NOT NULL,
    -- Days of credit from the day the goods arrive; 0 is cash on delivery.
    payment_terms_days integer     NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
    -- Days the deliveries take from the day the order is sent, when known.
    lead_time_days     integer CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365),
    revision           bigint      NOT NULL CHECK (revision >= 1),
    saved_by           uuid        NOT NULL,
    authorized_by      uuid        NOT NULL,
    updated_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT supplier_id_is_uuid_v7 CHECK (is_uuid_v7(id))
);

-- The name is unique per business ignoring capitals, like on the register.
CREATE UNIQUE INDEX supplier_unique_name ON supplier (tenant_id, lower(name));

-- The many-to-many relation between products and suppliers, with its attributes: one or several codes of the supplier
-- for a product, each with the cost of its list and how it sells it. The register sends the whole list for a supplier
-- and a product, so the list is replaced. The product may not be in the catalog of the core yet: no foreign key.
CREATE TABLE supplier_product_code
(
    tenant_id     uuid   NOT NULL DEFAULT current_tenant_id(),
    supplier_id   uuid   NOT NULL,
    product_id    uuid   NOT NULL,
    supplier_code text   NOT NULL CHECK (length(supplier_code) BETWEEN 1 AND 64),
    list_cost_e6  bigint CHECK (list_cost_e6 IS NULL OR list_cost_e6 >= 0),
    purchase_unit text CHECK (purchase_unit IS NULL OR length(purchase_unit) BETWEEN 1 AND 60),
    PRIMARY KEY (tenant_id, supplier_id, product_id, supplier_code),
    CONSTRAINT supplier_product_code_supplier_fk FOREIGN KEY (tenant_id, supplier_id) REFERENCES supplier (tenant_id, id)
);

CREATE INDEX supplier_product_code_product_idx ON supplier_product_code (tenant_id, product_id);

-- An order the register marked as sent. It never changes: the reception of F2-13 is compared with it.
CREATE TABLE purchase_order
(
    tenant_id     uuid        NOT NULL DEFAULT current_tenant_id(),
    id            uuid        NOT NULL,
    op_id         uuid        NOT NULL,
    register_id   uuid        NOT NULL,
    folio         integer     NOT NULL CHECK (folio >= 1),
    supplier_id   uuid        NOT NULL,
    supplier_name text        NOT NULL CHECK (length(supplier_name) BETWEEN 1 AND 100),
    notes         text CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 500),
    total_cents   bigint      NOT NULL CHECK (total_cents >= 0),
    sent_by       uuid        NOT NULL,
    authorized_by uuid        NOT NULL,
    sent_at       timestamptz NOT NULL,
    received_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT purchase_order_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT purchase_order_supplier_fk FOREIGN KEY (tenant_id, supplier_id) REFERENCES supplier (tenant_id, id),
    -- The folio is per register: two registers number their own orders.
    CONSTRAINT purchase_order_folio_unique UNIQUE (tenant_id, register_id, folio)
);

CREATE TABLE purchase_order_line
(
    tenant_id        uuid    NOT NULL DEFAULT current_tenant_id(),
    order_id         uuid    NOT NULL,
    line_number      integer NOT NULL CHECK (line_number >= 1),
    product_id       uuid    NOT NULL,
    description      text    NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
    supplier_code    text CHECK (supplier_code IS NULL OR length(supplier_code) BETWEEN 1 AND 64),
    barcode          text CHECK (barcode IS NULL OR length(barcode) BETWEEN 1 AND 64),
    unit             text    NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
    quantity_milli   bigint  NOT NULL CHECK (quantity_milli BETWEEN 1 AND 100000000),
    unit_cost_e6     bigint CHECK (unit_cost_e6 IS NULL OR unit_cost_e6 >= 0),
    line_total_cents bigint CHECK (line_total_cents IS NULL OR line_total_cents >= 0),
    PRIMARY KEY (tenant_id, order_id, line_number),
    CONSTRAINT purchase_order_line_cost_and_amount CHECK ((unit_cost_e6 IS NULL) = (line_total_cents IS NULL)),
    CONSTRAINT purchase_order_line_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id)
);

-- When a product is reordered and how far to fill it. minimum <= reorder point < maximum.
CREATE TABLE product_reorder_level
(
    tenant_id           uuid        NOT NULL DEFAULT current_tenant_id(),
    product_id          uuid        NOT NULL,
    minimum_milli       bigint      NOT NULL CHECK (minimum_milli >= 1),
    reorder_point_milli bigint CHECK (reorder_point_milli IS NULL OR reorder_point_milli >= minimum_milli),
    maximum_milli       bigint CHECK (maximum_milli IS NULL OR maximum_milli > coalesce(reorder_point_milli, minimum_milli)),
    saved_by            uuid        NOT NULL,
    authorized_by       uuid        NOT NULL,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, product_id)
);

ALTER TABLE supplier ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_isolation ON supplier
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE supplier_product_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_product_code FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_product_code_isolation ON supplier_product_code
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE purchase_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_order_isolation ON purchase_order
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE purchase_order_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_line FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_order_line_isolation ON purchase_order_line
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

ALTER TABLE product_reorder_level ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_reorder_level FORCE ROW LEVEL SECURITY;
CREATE POLICY product_reorder_level_isolation ON product_reorder_level
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- A sent order and its lines are a document: never edited, never deleted.
CREATE TRIGGER purchase_order_append_only BEFORE UPDATE OR DELETE ON purchase_order
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER purchase_order_line_append_only BEFORE UPDATE OR DELETE ON purchase_order_line
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON purchase_order, purchase_order_line FROM pos_app;

-- A supplier is given up, never deleted.
REVOKE DELETE, TRUNCATE ON supplier FROM pos_app;
