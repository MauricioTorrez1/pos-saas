-- F2-01: the self-invoicing code of a sale (ADR 0091).
-- The ticket prints a 12-letter code that a customer types in the public portal. The register prints it without
-- internet, so it is not stored by the register: it is the last 60 bits of the sale id (UUIDv7, random there) written
-- in Crockford base 32. The register and the core compute it with the same rule; this column lets the core find it.

CREATE FUNCTION self_invoice_code(sale_id uuid) RETURNS text
    LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS
$$
DECLARE
    alphabet CONSTANT text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    -- 15 hex digits are the last 60 bits; the leading zero keeps the bigint positive.
    low_bits bigint := ('x' || lpad(right(replace(sale_id::text, '-', ''), 15), 16, '0'))::bit(64)::bigint;
    code text := '';
BEGIN
    FOR chunk IN REVERSE 11..0 LOOP
        code := code || substr(alphabet, ((low_bits >> (chunk * 5)) & 31)::int + 1, 1);
    END LOOP;
    RETURN code;
END
$$;

ALTER TABLE sale ADD COLUMN self_invoice_code text GENERATED ALWAYS AS (self_invoice_code(id)) STORED;

CREATE INDEX sale_self_invoice_code_idx ON sale (self_invoice_code);

-- The portal has no session, so it does not know the business yet. This policy lets a transaction with no business
-- pinned see exactly the sales whose code it set in app.self_invoice_code, and nothing else; the core then pins the
-- business of that sale and goes on under the usual isolation. With a business pinned the policy adds nothing.
CREATE POLICY sale_self_invoice_lookup ON sale
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND self_invoice_code = nullif(current_setting('app.self_invoice_code', true), ''));
