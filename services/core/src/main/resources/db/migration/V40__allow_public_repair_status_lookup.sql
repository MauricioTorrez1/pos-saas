-- F2-24: the public status page of a repair (ADR 0137). The page has no session, so the core does not know the business
-- yet. This policy lets a transaction with no business pinned see exactly the orders whose folio it set in
-- app.repair_lookup_folio, and nothing else; the core compares the phone, pins the business of the one order that
-- matches and reads its states under the usual isolation. With a business pinned the policy adds nothing, and it never
-- allows a write: the isolation policy still guards those.
CREATE POLICY repair_order_public_lookup ON repair_order
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND folio = nullif(current_setting('app.repair_lookup_folio', true), ''));
