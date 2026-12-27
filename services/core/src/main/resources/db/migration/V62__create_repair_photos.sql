-- F2-18 (ADR 0164): the photos a register takes when it receives a device. The image lives in a private bucket of
-- Supabase Storage; this table keeps only what the core needs to find it, prove it is the same file and say who took it.

CREATE TABLE repair_photo
(
    tenant_id    uuid        NOT NULL DEFAULT current_tenant_id(),
    -- The UUIDv7 the register chose: it is also the idempotency key of the upload.
    id           uuid        NOT NULL,
    order_id     uuid        NOT NULL,
    register_id  uuid        NOT NULL,
    -- {tenantId}/{orderId}/{photoId}.{ext} inside the bucket; never a public address.
    object_key   text        NOT NULL CHECK (length(object_key) BETWEEN 1 AND 200),
    content_type text        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    size_bytes   integer     NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
    -- SHA-256 of the stored file, after the core removed its metadata, in lowercase hexadecimal.
    sha256       text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    taken_at     timestamptz NOT NULL,
    taken_by     uuid        NOT NULL,
    stored_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT repair_photo_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT repair_photo_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
    CONSTRAINT repair_photo_object_key_unique UNIQUE (tenant_id, object_key)
);

CREATE INDEX repair_photo_order_idx ON repair_photo (tenant_id, order_id, taken_at);

ALTER TABLE repair_photo ENABLE ROW LEVEL SECURITY;
ALTER TABLE repair_photo FORCE ROW LEVEL SECURITY;
CREATE POLICY repair_photo_isolation ON repair_photo
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

CREATE TRIGGER repair_photo_append_only BEFORE UPDATE OR DELETE ON repair_photo
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON repair_photo FROM pos_app;
