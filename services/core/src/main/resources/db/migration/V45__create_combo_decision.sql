-- F5-08: what the owner decided about a combo the analytics service suggested (ADR 0146).
--
-- An approval creates a bundle_price promotion rule with the same id, so the rule always points back to the suggestion
-- it came from: the pair, the day the combos were asked for (the suggested_on that F5-09 rebuilds them with, ADR 0143)
-- and what the analysis expected (lift, attach rate, tickets together). A dismissal hides the pair from the panel until
-- dismissed_until. A pair can be decided more than once over time; the newest decision is the one that counts.
--
-- The lift and the attach rate are proportions, not money, so numeric is exact enough; prices stay integer cents.

CREATE TABLE combo_decision
(
    id                        uuid          PRIMARY KEY,
    tenant_id                 uuid          NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    product_a                 uuid          NOT NULL,
    product_b                 uuid          NOT NULL,
    decision                  text          NOT NULL CHECK (decision IN ('approved', 'dismissed')),
    promotion_rule_id         uuid          REFERENCES promotion_rule (id),
    suggested_on              date          NOT NULL,
    expected_lift             numeric(12, 4) NOT NULL CHECK (expected_lift > 0),
    expected_attach_rate      numeric(5, 4) NOT NULL CHECK (expected_attach_rate BETWEEN 0 AND 1),
    expected_baskets_together integer       NOT NULL CHECK (expected_baskets_together >= 1),
    -- What was approved, so a repeated request can be told from a different one and F5-09 can compare prices.
    bundle_price_cents        bigint        CHECK (bundle_price_cents IS NULL OR bundle_price_cents >= 0),
    min_margin_bp             integer       CHECK (min_margin_bp IS NULL OR min_margin_bp BETWEEN 0 AND 9000),
    margin_bp                 integer,
    valid_from                date,
    valid_until               date,
    dismiss_days              integer       CHECK (dismiss_days IS NULL OR dismiss_days BETWEEN 1 AND 365),
    dismissed_until           date,
    decided_by                uuid,
    decided_at                timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT combo_decision_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    -- One spelling per pair, the same order the analytics service uses.
    CONSTRAINT combo_decision_pair_ordered CHECK (product_a < product_b),
    CONSTRAINT combo_decision_approval_has_rule CHECK (
        (decision = 'approved') = (promotion_rule_id IS NOT NULL)
            AND (decision = 'approved') = (bundle_price_cents IS NOT NULL)
            AND (decision = 'dismissed') = (dismissed_until IS NOT NULL)
            AND (decision = 'dismissed') = (dismiss_days IS NOT NULL)),
    CONSTRAINT combo_decision_products_fk_a FOREIGN KEY (tenant_id, product_a) REFERENCES product (tenant_id, id),
    CONSTRAINT combo_decision_products_fk_b FOREIGN KEY (tenant_id, product_b) REFERENCES product (tenant_id, id)
);

CREATE INDEX combo_decision_pair ON combo_decision (tenant_id, product_a, product_b, decided_at DESC);
CREATE UNIQUE INDEX combo_decision_rule ON combo_decision (promotion_rule_id) WHERE promotion_rule_id IS NOT NULL;

ALTER TABLE combo_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE combo_decision FORCE ROW LEVEL SECURITY;
CREATE POLICY combo_decision_isolation ON combo_decision
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
