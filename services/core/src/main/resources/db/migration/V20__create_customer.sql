-- F2-04 and F2-05: the customers of a business, their privacy notice and the sales they made (ADR 0088).
-- A customer holds personal data (LFPDPPP): it needs the accepted privacy notice before anything is kept, the panel
-- shows the fiscal data only to the owner and the manager, and the audit log records which fields changed, never their
-- values. A customer is never deleted, because sales point at it: it is given up (is_active false) or, when the person
-- asks for it, erased: every personal field is emptied and erased_at says when.

CREATE TABLE customer
(
    tenant_id              uuid        NOT NULL DEFAULT current_tenant_id(),
    id                     uuid        NOT NULL,
    name                   text        NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
    search_text            text GENERATED ALWAYS AS (catalog_search_key(name)) STORED,
    -- Digits only, with an optional leading + for another country, so a search by phone needs no formatting.
    phone                  text CHECK (phone ~ '^\+?[0-9]{7,15}$'),
    email                  text CHECK (length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    rfc                    text CHECK (rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
    legal_name             text CHECK (length(btrim(legal_name)) BETWEEN 1 AND 300),
    tax_regime             text CHECK (tax_regime ~ '^[0-9]{3}$'),
    postal_code            text CHECK (postal_code ~ '^[0-9]{5}$'),
    cfdi_use               text CHECK (cfdi_use ~ '^(G0[1-3]|I0[1-8]|D(0[1-9]|10)|S01|CP01|CN01)$'),
    notes                  text CHECK (length(notes) <= 500),
    is_active              boolean     NOT NULL DEFAULT true,
    erased_at              timestamptz,
    privacy_notice_version integer     NOT NULL CHECK (privacy_notice_version >= 1),
    privacy_accepted_at    timestamptz NOT NULL,
    privacy_recorded_by    uuid        NOT NULL,
    -- The copy with the highest revision wins; the panel and the registers both raise it on every change.
    revision               bigint      NOT NULL CHECK (revision >= 1),
    -- The key the panel sent when creating the customer; repeating the request returns the same customer.
    idempotency_key        uuid,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT customer_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT customer_idempotency_key_per_tenant UNIQUE (tenant_id, idempotency_key),
    -- Fiscal data is all or nothing: a CFDI needs the five fields.
    CONSTRAINT customer_fiscal_is_complete CHECK (
        (rfc IS NULL AND legal_name IS NULL AND tax_regime IS NULL AND postal_code IS NULL AND cfdi_use IS NULL)
        OR (rfc IS NOT NULL AND legal_name IS NOT NULL AND tax_regime IS NOT NULL AND postal_code IS NOT NULL AND cfdi_use IS NOT NULL)),
    -- An erased customer keeps no personal data and is never active again.
    CONSTRAINT customer_erased_keeps_nothing CHECK (
        erased_at IS NULL OR (phone IS NULL AND email IS NULL AND rfc IS NULL AND notes IS NULL AND NOT is_active))
);

CREATE INDEX customer_search_idx ON customer (tenant_id, search_text, id);
CREATE INDEX customer_phone_idx ON customer (tenant_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX customer_rfc_idx ON customer (tenant_id, rfc) WHERE rfc IS NOT NULL;

ALTER TABLE customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_isolation ON customer
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- Once erased, a customer stays erased: nothing can bring the personal data back under the same id.
CREATE FUNCTION customer_stays_erased() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF OLD.erased_at IS NOT NULL AND (NEW.erased_at IS DISTINCT FROM OLD.erased_at OR NEW.name IS DISTINCT FROM OLD.name
        OR NEW.phone IS NOT NULL OR NEW.email IS NOT NULL OR NEW.rfc IS NOT NULL OR NEW.notes IS NOT NULL OR NEW.is_active) THEN
        RAISE EXCEPTION 'an erased customer is never changed back';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
        RAISE EXCEPTION 'the identity of a customer never changes';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER customer_stays_erased
    BEFORE UPDATE ON customer
    FOR EACH ROW EXECUTE FUNCTION customer_stays_erased();

REVOKE DELETE, TRUNCATE ON customer FROM pos_app;

-- The customer a cashier attached to a sale. No foreign key, like product_id in a line: a sale is a record of what
-- happened and it is stored even if the customer it names reaches the core later.
ALTER TABLE sale ADD COLUMN customer_id uuid;
CREATE INDEX sale_customer_idx ON sale (tenant_id, customer_id, completed_at DESC) WHERE customer_id IS NOT NULL;
