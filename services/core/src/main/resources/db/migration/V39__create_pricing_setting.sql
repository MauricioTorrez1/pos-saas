-- F5-04/F5-06: the pricing settings of a business (ADR 0136). One row per business, created the first time the owner
-- changes a setting; a business without a row uses the defaults, which the code also knows.
--
-- min_margin_bp is the lowest margin over the price before VAT that the owner accepts, in basis points
-- (1500 = 15 %). The analytics service hides every combo below it (ADR 0134) and the core will check it again when a
-- suggestion becomes a rule (F5-08). Bounded like the analytics query: 0 to 9000 (90 %).

CREATE TABLE pricing_setting
(
    tenant_id     uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    min_margin_bp integer     NOT NULL DEFAULT 1500 CHECK (min_margin_bp BETWEEN 0 AND 9000),
    updated_by    uuid,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

ALTER TABLE pricing_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_setting_isolation ON pricing_setting
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
