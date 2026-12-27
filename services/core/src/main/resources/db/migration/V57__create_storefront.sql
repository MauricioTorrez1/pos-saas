-- F3-01/F3-02: the public storefront of a business (ADR 0155). Both tables carry tenant_id and forced row-level
-- security. The public pages have no session, so the core finds the business by the slug of its storefront through
-- the lookup policy below, pins that business and reads its products under the usual isolation.

CREATE TABLE storefront_setting
(
    tenant_id           uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    -- The name of the storefront in its address (/tienda/<slug>): unique among every business.
    slug                text        NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' AND slug !~ '--'),
    display_name        text        NOT NULL CHECK (display_name = btrim(display_name) AND length(display_name) BETWEEN 1 AND 80),
    description         text CHECK (description IS NULL OR length(description) <= 300),
    -- Off until the owner turns it on: a storefront is never public by accident.
    enabled             boolean     NOT NULL DEFAULT false,
    -- What the web keeps back of every product, in thousandths of its base unit, because a register may already have
    -- sold it offline (F3-02).
    safety_margin_milli bigint      NOT NULL DEFAULT 0 CHECK (safety_margin_milli BETWEEN 0 AND 1000000000),
    -- At or below this much left after the margin, the web says "few left".
    low_stock_milli     bigint      NOT NULL DEFAULT 3000 CHECK (low_stock_milli BETWEEN 0 AND 1000000000),
    updated_by          uuid,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id),
    CONSTRAINT storefront_setting_slug_unique UNIQUE (slug)
);

-- A product the owner published. Publishing is having a row; unpublishing deletes it (settings, not a ledger).
CREATE TABLE storefront_product
(
    tenant_id           uuid        NOT NULL DEFAULT current_tenant_id(),
    product_id          uuid        NOT NULL,
    category            text CHECK (category IS NULL OR (category = btrim(category) AND length(category) BETWEEN 1 AND 60)),
    description         text CHECK (description IS NULL OR length(description) <= 1000),
    -- An image already published elsewhere; only https, and the servers never download it.
    image_url           text CHECK (image_url IS NULL OR (image_url ~ '^https://[^\s"''<>]+$' AND length(image_url) <= 500)),
    -- Replaces the margin of the storefront for this product when set.
    safety_margin_milli bigint CHECK (safety_margin_milli IS NULL OR safety_margin_milli BETWEEN 0 AND 1000000000),
    published_at        timestamptz NOT NULL DEFAULT now(),
    updated_by          uuid,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, product_id),
    CONSTRAINT storefront_product_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX storefront_product_category_idx ON storefront_product (tenant_id, category);

DO
$$
    DECLARE
        storefront_table text;
    BEGIN
        FOREACH storefront_table IN ARRAY ARRAY ['storefront_setting', 'storefront_product']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', storefront_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', storefront_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               storefront_table || '_isolation', storefront_table);
            END LOOP;
    END
$$;

-- A transaction with no business pinned sees the storefront whose slug it set in app.storefront_slug, or every
-- storefront when it set app.storefront_directory to 'on' (the sitemap), and only storefronts that are turned on. With
-- a business pinned the policy adds nothing, and it never allows a write: the isolation policy still guards those.
CREATE POLICY storefront_setting_public_lookup ON storefront_setting
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND enabled
        AND (slug = nullif(current_setting('app.storefront_slug', true), '')
            OR current_setting('app.storefront_directory', true) = 'on'));
