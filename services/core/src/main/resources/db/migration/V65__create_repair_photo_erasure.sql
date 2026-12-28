-- ADR 0167: the photos of the repair orders of a customer who asked to erase their personal data. repair_photo stays
-- append-only; this table only adds rows: one per order whose photos were erased. Its existence hides the photos of the
-- order from every reader and refuses new uploads; the files leave the bucket through the outbox, retried until they go.

CREATE TABLE repair_photo_erasure
(
    tenant_id   uuid        NOT NULL DEFAULT current_tenant_id(),
    order_id    uuid        NOT NULL,
    customer_id uuid        NOT NULL,
    -- The CustomerErased event that asked for it, so a retry recognizes its own rows.
    event_id    uuid        NOT NULL,
    erased_by   uuid,
    -- How many photos the order had when it was erased.
    photo_count integer     NOT NULL CHECK (photo_count >= 0),
    erased_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, order_id),
    CONSTRAINT repair_photo_erasure_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);

ALTER TABLE repair_photo_erasure ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_photo_erasure FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_photo_erasure_isolation ON repair_photo_erasure
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

CREATE TRIGGER repair_photo_erasure_append_only BEFORE UPDATE OR DELETE ON repair_photo_erasure
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON repair_photo_erasure FROM pos_app;

CREATE INDEX repair_order_customer_idx ON repair_order (tenant_id, customer_id) WHERE customer_id IS NOT NULL;
