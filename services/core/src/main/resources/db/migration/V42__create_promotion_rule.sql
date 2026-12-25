-- F3-10: the promotion rules of a business (ADR 0141). The definition is the JSON of the shared contract
-- (packages/contracts/schemas/promotion-rule.schema.json), always written in its canonical form by the core, which
-- checks it with the same code as the register before saving. The registers download it through the change feed.
--
-- revision grows with every change, so a register keeps only the newest copy and the API refuses an edit made over an
-- older one. A removed rule keeps its row with deleted_at, because the sales that apply it (F3-14) will point to it;
-- the registers get a tombstone.

CREATE TABLE promotion_rule
(
    id         uuid        PRIMARY KEY,
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    revision   bigint      NOT NULL CHECK (revision >= 1),
    definition jsonb       NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND definition ? 'schemaVersion'),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE INDEX promotion_rule_in_force ON promotion_rule (tenant_id) WHERE deleted_at IS NULL;

ALTER TABLE promotion_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE promotion_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY promotion_rule_isolation ON promotion_rule
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
