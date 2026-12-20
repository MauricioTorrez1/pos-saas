-- E1-82: a register joins the core with a short key or a QR (ADR 0117). The key has 8 characters, so the core must find
-- its business from the key alone, a key can re-enroll a register that already exists, and a lost answer can be retried.

-- A typed key has no business in it, so its hash must point at one row in the whole database, not one per business.
ALTER TABLE enrollment_code DROP CONSTRAINT enrollment_code_hash_per_tenant;
CREATE UNIQUE INDEX enrollment_code_hash_unique ON enrollment_code (code_hash);

-- NULL means the operator command issued the code (ADR 0117), while production has no sign-in yet.
ALTER TABLE enrollment_code ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE enrollment_code
    -- The register this code enrolls again: redeeming it replaces that register's credential instead of creating one.
    ADD COLUMN target_register_id uuid,
    -- The UUIDv7 the register sent when it spent the code, so the same register can retry after a lost answer.
    ADD COLUMN redeem_request_id  uuid,
    ADD CONSTRAINT enrollment_code_target_register_fk FOREIGN KEY (tenant_id, target_register_id) REFERENCES register (tenant_id, id),
    ADD CONSTRAINT enrollment_code_request_needs_redemption CHECK (redeem_request_id IS NULL OR redeemed_at IS NOT NULL);

-- The register has no credential yet, so the core does not know the business. This policy lets a transaction with no
-- business pinned see exactly the code whose hash it set in app.enrollment_code_hash, and nothing else, as the
-- self-invoicing portal does (ADR 0091). Whoever asks already knows the key. With a business pinned it adds nothing.
CREATE POLICY enrollment_code_lookup ON enrollment_code
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND code_hash = nullif(current_setting('app.enrollment_code_hash', true), ''));
