-- F4-01, F4-02 and F4-03: self-service sign-up, the setup of a business by its type and its plan (ADR 0156).
--
-- tenant gains the short name it signed up with (slug, unique among every business), its optional RFC and its type.
-- tenant_plan says which plan each business is on; tenant_setup keeps what the setup wizard chose. Both have one row per
-- business, tenant_id and forced row-level security. Every business that exists before this migration was set up by the
-- operator (in production, only the family hardware store) and gets the unlimited internal plan.

-- The business ------------------------------------------------------------------------------------------------------

ALTER TABLE tenant
    ADD COLUMN slug          text CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' AND strpos(slug, '--') = 0),
    ADD COLUMN rfc           text CHECK (rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
    ADD COLUMN business_type text CHECK (business_type IN ('hardware', 'ice_cream', 'other'));

CREATE UNIQUE INDEX tenant_slug_unique ON tenant (slug);

-- The public sign-up has no business pinned yet, so the isolation policy hides every other business and the core could
-- not tell whether a slug is taken before it sends the invitation e-mail. Like the folio of /reparacion (ADR 0137), a
-- transaction without a business sees only the business whose slug it put in app.signup_slug, and cannot write.
CREATE POLICY tenant_signup_slug_lookup ON tenant
    FOR SELECT
    USING (current_tenant_id() IS NULL AND slug = nullif(current_setting('app.signup_slug', true), ''));

-- The plan of each business -----------------------------------------------------------------------------------------

CREATE TABLE tenant_plan
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    plan       text        NOT NULL CHECK (plan IN ('free', 'basic', 'pro', 'internal')),
    changed_by uuid,
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

ALTER TABLE tenant_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_plan FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_plan_isolation ON tenant_plan
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- The migration role owns the tables, so row-level security does not hide any business from it.
INSERT INTO tenant_plan (tenant_id, plan)
SELECT id, 'internal'
FROM tenant;

-- What the setup wizard chose -----------------------------------------------------------------------------------------

CREATE TABLE tenant_setup
(
    tenant_id           uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    business_type       text        NOT NULL CHECK (business_type IN ('hardware', 'ice_cream', 'other')),
    -- Module keys of ADR 0156; the effective ones are these and those of the plan.
    modules             text[]      NOT NULL,
    units               text[]      NOT NULL CHECK (cardinality(units) >= 1
        AND units <@ ARRAY ['piece', 'meter', 'kilogram', 'liter']::text[]),
    categories          text[]      NOT NULL,
    default_tax_rate_bp integer     NOT NULL CHECK (default_tax_rate_bp IN (0, 800, 1600)),
    prices_include_tax  boolean     NOT NULL,
    ticket_header       text        NOT NULL CHECK (length(ticket_header) BETWEEN 1 AND 400),
    shortcuts           jsonb       NOT NULL CHECK (jsonb_typeof(shortcuts) = 'object'),
    revision            integer     NOT NULL CHECK (revision >= 1),
    applied_by          uuid,
    applied_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

ALTER TABLE tenant_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_setup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_setup_isolation ON tenant_setup
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
