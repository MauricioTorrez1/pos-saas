-- F2-02: the invoicing settings of a business (ADR 0093). One row per business, created the first time the owner
-- changes a setting; a business without a row uses the defaults, which the code also knows.
--
-- sale_in_global_policy decides what happens when a customer asks for the invoice of a sale that is already in a
-- stamped global invoice (SAT motive 04, ADR 0080):
--   refuse      nobody invoices it; the store explains that the sale went into the global.
--   store_only  (default) the panel invoices it and flags the global to cancel with motive 04 and issue again;
--               the public portal sends the buyer to the store.
--   allow       the public portal also invoices it and flags the global the same way.
-- A global that is still being stamped always refuses, whatever the setting.

CREATE TABLE invoicing_setting
(
    tenant_id             uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    sale_in_global_policy text        NOT NULL DEFAULT 'store_only'
        CHECK (sale_in_global_policy IN ('refuse', 'store_only', 'allow')),
    updated_by            uuid,
    updated_at            timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

ALTER TABLE invoicing_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoicing_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY invoicing_setting_isolation ON invoicing_setting
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
