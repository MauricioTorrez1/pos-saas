-- Follow-ups of F3-14 (ADR 0144) and F5-09 (ADR 0143), ADR 0147.

-- The analytics role measures each promotion from the rule that priced each line (F5-09). It reads the lines'
-- promotions and nothing else of them: neither the rule revisions nor the discrepancies, which are the owner's review.
-- Row-level security of V44 still shows one business at a time; the Data API roles get nothing (ADR 0129).
GRANT SELECT ON sale_line_promotion TO pos_analytics;

-- The owner marks a flagged sale as reviewed. promotion_discrepancy is append-only, so the review is a record of its
-- own: one per discrepancy, never changed nor removed, written with the audit entry in the same transaction.
CREATE TABLE promotion_discrepancy_review
(
    tenant_id       uuid        NOT NULL DEFAULT current_tenant_id(),
    discrepancy_id  uuid        NOT NULL,
    reviewed_by     uuid        NOT NULL,
    reviewed_at     timestamptz NOT NULL DEFAULT now(),
    note            text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
    PRIMARY KEY (tenant_id, discrepancy_id),
    CONSTRAINT promotion_discrepancy_review_discrepancy_fk
        FOREIGN KEY (tenant_id, discrepancy_id) REFERENCES promotion_discrepancy (tenant_id, id),
    CONSTRAINT promotion_discrepancy_review_user_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES app_user (tenant_id, id)
);

ALTER TABLE promotion_discrepancy_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE promotion_discrepancy_review FORCE ROW LEVEL SECURITY;
CREATE POLICY promotion_discrepancy_review_isolation ON promotion_discrepancy_review
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE TRIGGER promotion_discrepancy_review_append_only
    BEFORE UPDATE OR DELETE ON promotion_discrepancy_review FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON promotion_discrepancy_review FROM pos_app;
