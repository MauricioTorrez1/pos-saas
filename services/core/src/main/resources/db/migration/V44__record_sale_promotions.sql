-- F3-14: the promotions a register applied to a sale, and what the core found when it checked them (ADR 0143).
--
-- A line promotions could touch keeps what it cost before them (promotion_base_cents) and one row per rule that took
-- something off it. A line promotions never touch (a price typed by hand, a club list, a package with its own price,
-- a miscellaneous item, or a register older than F3-14) keeps promotion_base_cents NULL and has no rows.
--
-- The core evaluates every sale again with the rules as they stood when it was completed, so it keeps every revision
-- of every rule. When it finds a different discount it flags the sale for the owner: it never rejects nor rewrites a
-- sale the customer already paid.

ALTER TABLE sale_line
    ADD COLUMN promotion_base_cents bigint
        CONSTRAINT sale_line_promotion_base_covers_total
            CHECK (promotion_base_cents IS NULL OR promotion_base_cents >= line_total_cents);

CREATE TABLE sale_line_promotion
(
    tenant_id     uuid     NOT NULL DEFAULT current_tenant_id(),
    sale_line_id  uuid     NOT NULL,
    position      smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
    sale_id       uuid     NOT NULL,
    rule_id       uuid     NOT NULL,
    rule_revision bigint   NOT NULL CHECK (rule_revision >= 1),
    rule_name     text     NOT NULL CHECK (length(rule_name) BETWEEN 1 AND 120),
    discount_cents bigint  NOT NULL CHECK (discount_cents >= 1),
    PRIMARY KEY (tenant_id, sale_line_id, position),
    CONSTRAINT sale_line_promotion_line_fk FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id),
    CONSTRAINT sale_line_promotion_sale_fk FOREIGN KEY (tenant_id, sale_id) REFERENCES sale (tenant_id, id)
);

CREATE INDEX sale_line_promotion_sale_idx ON sale_line_promotion (tenant_id, sale_id);
CREATE INDEX sale_line_promotion_rule_idx ON sale_line_promotion (tenant_id, rule_id);

-- Every revision of every rule, written by the trigger below in the same transaction as the change.
CREATE TABLE promotion_rule_revision
(
    tenant_id   uuid        NOT NULL,
    rule_id     uuid        NOT NULL,
    revision    bigint      NOT NULL CHECK (revision >= 1),
    definition  jsonb       NOT NULL,
    removed     boolean     NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, rule_id, revision)
);

CREATE INDEX promotion_rule_revision_moment_idx ON promotion_rule_revision (tenant_id, recorded_at);

CREATE FUNCTION record_promotion_rule_revision() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    INSERT INTO promotion_rule_revision (tenant_id, rule_id, revision, definition, removed, recorded_at)
    VALUES (NEW.tenant_id, NEW.id, NEW.revision, NEW.definition, NEW.deleted_at IS NOT NULL, now());
    RETURN NEW;
END
$$;

CREATE TRIGGER promotion_rule_revision_record
    AFTER INSERT OR UPDATE ON promotion_rule
    FOR EACH ROW EXECUTE FUNCTION record_promotion_rule_revision();

-- The rules that exist today count since they were last changed; their older revisions are gone.
INSERT INTO promotion_rule_revision (tenant_id, rule_id, revision, definition, removed, recorded_at)
SELECT tenant_id, id, revision, definition, deleted_at IS NOT NULL, coalesce(deleted_at, updated_at)
FROM promotion_rule;

-- A sale whose promotions the core could not confirm. One per sale: the detail holds every line that differed.
CREATE TABLE promotion_discrepancy
(
    tenant_id               uuid        NOT NULL DEFAULT current_tenant_id(),
    id                      uuid        NOT NULL DEFAULT uuid_v7(),
    sale_id                 uuid        NOT NULL,
    detected_at             timestamptz NOT NULL DEFAULT now(),
    reason                  text        NOT NULL CHECK (reason IN ('discount_differs', 'could_not_revalidate')),
    applied_discount_cents  bigint      NOT NULL CHECK (applied_discount_cents >= 0),
    -- NULL when the core could not evaluate the sale.
    expected_discount_cents bigint CHECK (expected_discount_cents >= 0),
    detail                  jsonb       NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT promotion_discrepancy_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT promotion_discrepancy_sale_unique UNIQUE (tenant_id, sale_id),
    CONSTRAINT promotion_discrepancy_sale_fk FOREIGN KEY (tenant_id, sale_id) REFERENCES sale (tenant_id, id)
);

CREATE INDEX promotion_discrepancy_detected_idx ON promotion_discrepancy (tenant_id, detected_at);

-- Row-level security and append-only protection, as for the other records of a sale (V5).
DO
$$
    DECLARE
        record_table text;
    BEGIN
        FOREACH record_table IN ARRAY ARRAY ['sale_line_promotion', 'promotion_rule_revision', 'promotion_discrepancy']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', record_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', record_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               record_table || '_isolation', record_table);
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               record_table || '_append_only', record_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', record_table);
            END LOOP;
    END
$$;

