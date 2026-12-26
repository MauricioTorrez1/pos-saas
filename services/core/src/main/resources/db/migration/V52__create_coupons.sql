-- F3-15: coupons and their uses (ADR 0153).
--
-- coupon keeps the definition of the shared contract (packages/contracts/schemas/coupon.schema.json), always canonical,
-- with a revision that grows with each change and a soft delete. The code is copied to its own column so it is unique
-- among the coupons of a business that were not removed; it never changes after the coupon is created.
--
-- coupon_redemption is one use of a coupon, keyed by the UUIDv7 the register chose when it claimed it: the idempotency
-- key of the claim and of the sale that used it, so a request sent twice never counts twice. A use counts while it is
-- redeemed, or claimed and not yet expired. It keeps a copy of the definition it was claimed with, so the core checks
-- the discount of the sale with what the register was told. There is no foreign key to coupon: a register may send a
-- use of a coupon this core does not know, which is kept and flagged instead of sending the sale to quarantine.

CREATE TABLE coupon
(
    id         uuid        PRIMARY KEY,
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    code       text        NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{2,23}$'),
    revision   bigint      NOT NULL CHECK (revision >= 1),
    definition jsonb       NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND definition ->> 'code' = code),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT coupon_id_is_uuid_v7 CHECK (is_uuid_v7(id))
);

CREATE UNIQUE INDEX coupon_code_unique ON coupon (tenant_id, code) WHERE deleted_at IS NULL;

ALTER TABLE coupon ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupon FORCE ROW LEVEL SECURITY;
CREATE POLICY coupon_isolation ON coupon
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

CREATE TABLE coupon_redemption
(
    id              uuid        PRIMARY KEY,
    tenant_id       uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    coupon_id       uuid        NOT NULL,
    code            text        NOT NULL,
    coupon_revision bigint      NOT NULL CHECK (coupon_revision >= 1),
    -- The definition the register was answered with (or, offline, the one in force when the sale arrived).
    definition      jsonb,
    register_id     uuid        NOT NULL,
    customer_id     uuid,
    sale_id         uuid,
    status          text        NOT NULL CHECK (status IN ('claimed', 'redeemed', 'released')),
    offline         boolean     NOT NULL DEFAULT false,
    claimed_at      timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz,
    redeemed_at     timestamptz,
    released_at     timestamptz,
    -- Why a sale used it outside the rules: limit_exceeded, claim_expired, not_offline_eligible, coupon_removed,
    -- coupon_unknown or redemption_reused. The sale is kept anyway: the customer already paid (ADR 0144).
    out_of_policy   text,
    CONSTRAINT coupon_redemption_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT coupon_redemption_redeemed_has_sale CHECK ((status = 'redeemed') = (sale_id IS NOT NULL)),
    CONSTRAINT coupon_redemption_claim_expires CHECK (status <> 'claimed' OR expires_at IS NOT NULL),
    CONSTRAINT coupon_redemption_sale_fk FOREIGN KEY (tenant_id, sale_id) REFERENCES sale (tenant_id, id)
);

-- One coupon per sale.
CREATE UNIQUE INDEX coupon_redemption_sale ON coupon_redemption (tenant_id, sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX coupon_redemption_counting ON coupon_redemption (tenant_id, coupon_id, status);
CREATE INDEX coupon_redemption_buyer ON coupon_redemption (tenant_id, coupon_id, customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE coupon_redemption ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupon_redemption FORCE ROW LEVEL SECURITY;
CREATE POLICY coupon_redemption_isolation ON coupon_redemption
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
