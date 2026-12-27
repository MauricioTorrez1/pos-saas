-- F4-19, F4-21: tables and kitchen tickets for a restaurant, and the medical prescription of a pharmacy (ADR 0158).
--
-- The owner turns modules on per business: with none on, a business sells exactly as before. The map of tables and the
-- kitchen stations are configuration the owner edits in the panel; the open check of a table lives in the register,
-- and only the sale that charges it, with its table, comes up. A product may ask for the medical prescription at sale
-- (and keep it, as an antibiotic), which is copied onto each line that sold it.
--
-- Like sale_line, the records of a sale do not reference product nor dining_table: a sale is never sent to quarantine
-- because of its prescription or its table.

-- Modules -------------------------------------------------------------------------------------------------------------

CREATE TABLE business_module
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id(),
    module     text        NOT NULL CHECK (module IN ('dining', 'pharmacy')),
    enabled    boolean     NOT NULL,
    updated_by uuid        NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, module)
);

-- Tables and stations -------------------------------------------------------------------------------------------------

-- A table of a branch. Its place is a cell of a grid of 12 columns by 8 rows. It is turned off, never deleted, because
-- past sales name it.
CREATE TABLE dining_table
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id(),
    id         uuid        NOT NULL,
    branch_id  uuid        NOT NULL,
    name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
    area       text CHECK (area IS NULL OR (length(area) BETWEEN 1 AND 40 AND area = btrim(area))),
    seats      int         NOT NULL CHECK (seats BETWEEN 1 AND 30),
    grid_x     int         NOT NULL CHECK (grid_x BETWEEN 0 AND 11),
    grid_y     int         NOT NULL CHECK (grid_y BETWEEN 0 AND 7),
    active     boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT dining_table_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT dining_table_branch_fk FOREIGN KEY (tenant_id, branch_id) REFERENCES branch (tenant_id, id)
);

-- Two active tables of a branch never share a name nor a cell.
CREATE UNIQUE INDEX dining_table_name_unique ON dining_table (tenant_id, branch_id, lower(name)) WHERE active;
CREATE UNIQUE INDEX dining_table_cell_unique ON dining_table (tenant_id, branch_id, grid_x, grid_y) WHERE active;

-- Where a part of an order is prepared, such as the kitchen or the bar. The first by position takes every product
-- that is in no station.
CREATE TABLE kitchen_station
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id(),
    id         uuid        NOT NULL,
    name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
    position   int         NOT NULL CHECK (position BETWEEN 1 AND 20),
    active     boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT kitchen_station_id_is_uuid_v7 CHECK (is_uuid_v7(id))
);

CREATE UNIQUE INDEX kitchen_station_name_unique ON kitchen_station (tenant_id, lower(name)) WHERE active;

-- A product is prepared in one station at most.
CREATE TABLE kitchen_station_product
(
    tenant_id  uuid NOT NULL DEFAULT current_tenant_id(),
    product_id uuid NOT NULL,
    station_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, product_id),
    CONSTRAINT kitchen_station_product_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
    CONSTRAINT kitchen_station_product_station_fk FOREIGN KEY (tenant_id, station_id) REFERENCES kitchen_station (tenant_id, id)
);

CREATE INDEX kitchen_station_product_station_idx ON kitchen_station_product (tenant_id, station_id);

-- The prescription ------------------------------------------------------------------------------------------------------

ALTER TABLE product
    ADD COLUMN prescription text NOT NULL DEFAULT 'none'
        CONSTRAINT product_prescription_known CHECK (prescription IN ('none', 'required', 'retained'));

-- A change sent by a register before 0.2.47 does not name it: NULL keeps the rule the product had.
ALTER TABLE product_controls_change
    ADD COLUMN prescription text CHECK (prescription IS NULL OR prescription IN ('none', 'required', 'retained'));

-- The prescription a line was sold with, as the cashier captured it.
CREATE TABLE sale_line_prescription
(
    tenant_id      uuid    NOT NULL DEFAULT current_tenant_id(),
    sale_line_id   uuid    NOT NULL,
    sale_id        uuid    NOT NULL,
    doctor_name    text    NOT NULL CHECK (length(doctor_name) BETWEEN 3 AND 120),
    doctor_license text    NOT NULL CHECK (doctor_license ~ '^[0-9]{7,8}$'),
    issued_on      date    NOT NULL,
    folio          text CHECK (folio IS NULL OR length(folio) BETWEEN 1 AND 40),
    retained       boolean NOT NULL,
    PRIMARY KEY (tenant_id, sale_line_id),
    CONSTRAINT sale_line_prescription_line_fk FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id)
);

CREATE INDEX sale_line_prescription_sale_idx ON sale_line_prescription (tenant_id, sale_id);

-- The table of a sale ---------------------------------------------------------------------------------------------------

-- The table a sale charged, as it was named then. A check charged in parts gives several sales with the same order_id.
CREATE TABLE sale_dining
(
    tenant_id  uuid NOT NULL DEFAULT current_tenant_id(),
    sale_id    uuid NOT NULL,
    order_id   uuid NOT NULL,
    table_id   uuid NOT NULL,
    table_name text NOT NULL CHECK (length(table_name) BETWEEN 1 AND 40),
    covers     int  NOT NULL CHECK (covers BETWEEN 1 AND 99),
    PRIMARY KEY (tenant_id, sale_id),
    CONSTRAINT sale_dining_sale_fk FOREIGN KEY (tenant_id, sale_id) REFERENCES sale (tenant_id, id)
);

CREATE INDEX sale_dining_order_idx ON sale_dining (tenant_id, order_id);

-- Row-level security on all of them; the records of a sale are also append-only, as the other ledgers (V5, V44, V47).
DO
$$
    DECLARE
        business_table text;
    BEGIN
        FOREACH business_table IN ARRAY ARRAY ['business_module', 'dining_table', 'kitchen_station', 'kitchen_station_product',
            'sale_line_prescription', 'sale_dining']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', business_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', business_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               business_table || '_isolation', business_table);
            END LOOP;
        FOREACH business_table IN ARRAY ARRAY ['sale_line_prescription', 'sale_dining']
            LOOP
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               business_table || '_append_only', business_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', business_table);
            END LOOP;
    END
$$;
