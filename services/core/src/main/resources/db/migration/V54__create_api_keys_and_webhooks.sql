-- F4-10 and F4-11: the public API keys and the outgoing webhooks of a business (ADR 0154).
--
-- api_key is a credential a business gives to its own programs. Only the SHA-256 of the whole key is stored; the key
-- itself is shown once, when it is created. The prefix is the part the owner sees in the list to tell keys apart.
-- A revoked key stays, so the audit log and the list still name it.
--
-- webhook_endpoint is a URL of the business that receives signed events. The signing secret is needed to sign every
-- delivery, so it cannot be a hash: it is kept encrypted with AES-256-GCM by the core (the key never reaches the
-- database), with the version of the key that encrypted it.
--
-- webhook_event is the outbox of the webhooks: the triggers below write one row, in the same transaction as the sale,
-- the stock movement or the product change, only when some enabled endpoint of the business wants that event.
-- webhook_delivery is one event for one endpoint, with its attempts; it is the delivery log of the panel.

CREATE TABLE api_key
(
    id           uuid        PRIMARY KEY,
    tenant_id    uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    name         text        NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
    -- posk_ plus the first 8 characters of the secret: enough to tell keys apart, useless to guess one.
    prefix       text        NOT NULL CHECK (prefix ~ '^posk_[A-Za-z0-9_-]{8}$'),
    key_hash     text        NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
    scopes       text[]      NOT NULL CHECK (cardinality(scopes) >= 1
        AND scopes <@ ARRAY ['catalog:read', 'stock:read', 'sales:read']::text[]),
    created_by   uuid        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    revoked_at   timestamptz,
    revoked_by   uuid,
    CONSTRAINT api_key_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT api_key_revocation_complete CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);

CREATE INDEX api_key_tenant_idx ON api_key (tenant_id, created_at DESC);

CREATE TABLE webhook_endpoint
(
    id                   uuid        PRIMARY KEY,
    tenant_id            uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    url                  text        NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 2000), -- https is enforced by WebhookUrlPolicy; http only for local tests
    description          text        CHECK (description IS NULL OR length(description) <= 200),
    events               text[]      NOT NULL CHECK (cardinality(events) >= 1
        AND events <@ ARRAY ['sale.completed', 'stock.changed', 'product.updated']::text[]),
    enabled              boolean     NOT NULL DEFAULT true,
    -- Why the core turned it off by itself; null while enabled or when the owner turned it off.
    disabled_reason      text        CHECK (disabled_reason IS NULL OR disabled_reason IN ('too_many_failures')),
    consecutive_failures integer     NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    -- 12-byte nonce followed by the AES-GCM ciphertext and tag of the signing secret.
    secret_ciphertext    bytea       NOT NULL,
    secret_key_version   text        NOT NULL CHECK (secret_key_version ~ '^[a-z0-9-]{1,20}$'),
    created_by           uuid        NOT NULL,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    deleted_at           timestamptz,
    CONSTRAINT webhook_endpoint_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT webhook_endpoint_reason_only_when_disabled CHECK (disabled_reason IS NULL OR NOT enabled),
    -- Lets the deliveries point at (tenant_id, id), so a delivery never mixes two businesses.
    CONSTRAINT webhook_endpoint_tenant_id_unique UNIQUE (tenant_id, id)
);

CREATE INDEX webhook_endpoint_tenant_idx ON webhook_endpoint (tenant_id) WHERE deleted_at IS NULL;

CREATE TABLE webhook_event
(
    id         uuid        PRIMARY KEY,
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    type       text        NOT NULL CHECK (type IN ('sale.completed', 'stock.changed', 'product.updated', 'webhook.test')),
    -- Ids and business values only: never personal data, so a URL of the business never receives more than its API.
    data       jsonb       NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT webhook_event_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT webhook_event_tenant_id_unique UNIQUE (tenant_id, id)
);

CREATE TABLE webhook_delivery
(
    id               uuid        PRIMARY KEY,
    tenant_id        uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    endpoint_id      uuid        NOT NULL,
    event_id         uuid        NOT NULL,
    status           text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
    attempts         integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    -- When the next attempt is due; while one runs it is pushed ahead as a lease, so a crashed attempt is retried.
    next_attempt_at  timestamptz,
    last_attempt_at  timestamptz,
    last_status_code integer     CHECK (last_status_code IS NULL OR last_status_code BETWEEN 100 AND 599),
    -- A short reason the core wrote, such as timeout or blocked_address; never the body of the answer.
    last_error       text        CHECK (last_error IS NULL OR length(last_error) <= 200),
    delivered_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT webhook_delivery_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT webhook_delivery_pending_has_time CHECK ((status = 'pending') = (next_attempt_at IS NOT NULL)),
    CONSTRAINT webhook_delivery_once_per_endpoint UNIQUE (tenant_id, endpoint_id, event_id),
    CONSTRAINT webhook_delivery_endpoint_fk FOREIGN KEY (tenant_id, endpoint_id) REFERENCES webhook_endpoint (tenant_id, id),
    CONSTRAINT webhook_delivery_event_fk FOREIGN KEY (tenant_id, event_id) REFERENCES webhook_event (tenant_id, id)
);

CREATE INDEX webhook_delivery_due_idx ON webhook_delivery (next_attempt_at, tenant_id) WHERE status = 'pending';
CREATE INDEX webhook_delivery_log_idx ON webhook_delivery (tenant_id, endpoint_id, created_at DESC);

DO
$$
    DECLARE
        business_table text;
    BEGIN
        FOREACH business_table IN ARRAY ARRAY ['api_key', 'webhook_endpoint', 'webhook_event', 'webhook_delivery']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', business_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', business_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               business_table || '_isolation', business_table);
            END LOOP;
    END
$$;

-- The events and the log are history: only the dispatcher moves a delivery forward, nothing is removed.
REVOKE DELETE, TRUNCATE ON webhook_event, webhook_delivery, api_key, webhook_endpoint FROM pos_app;
CREATE TRIGGER webhook_event_append_only BEFORE UPDATE OR DELETE ON webhook_event FOR EACH ROW EXECUTE FUNCTION reject_modification();

-- The dispatcher runs without a business. This policy lets a transaction with no business pinned, that set
-- app.webhook_dispatch_scan, see the deliveries that are due, so the core learns which businesses have work; it then
-- pins each business and reads its deliveries under the usual isolation. It never allows a write (same idea as V40).
CREATE POLICY webhook_delivery_dispatch_scan ON webhook_delivery
    FOR SELECT
    USING (current_tenant_id() IS NULL
        AND current_setting('app.webhook_dispatch_scan', true) = 'on'
        AND status = 'pending');

-- The outbox ---------------------------------------------------------------------------------------------------------

-- Writes an event and one pending delivery per enabled endpoint that wants it. It runs with the rights and the
-- business of the transaction that changed the data, so row-level security keeps it inside that business.
CREATE FUNCTION enqueue_webhook_event(event_tenant uuid, event_type text, event_data jsonb) RETURNS void
    LANGUAGE plpgsql AS
$$
DECLARE
    new_event uuid;
BEGIN
    IF NOT EXISTS (SELECT 1
                     FROM webhook_endpoint e
                    WHERE e.tenant_id = event_tenant
                      AND e.enabled
                      AND e.deleted_at IS NULL
                      AND event_type = ANY (e.events)) THEN
        RETURN;
    END IF;
    new_event := uuid_v7();
    INSERT INTO webhook_event (id, tenant_id, type, data) VALUES (new_event, event_tenant, event_type, event_data);
    INSERT INTO webhook_delivery (id, tenant_id, endpoint_id, event_id, next_attempt_at)
    SELECT uuid_v7(), event_tenant, e.id, new_event, now()
      FROM webhook_endpoint e
     WHERE e.tenant_id = event_tenant
       AND e.enabled
       AND e.deleted_at IS NULL
       AND event_type = ANY (e.events);
END
$$;

REVOKE ALL ON FUNCTION enqueue_webhook_event(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enqueue_webhook_event(uuid, text, jsonb) TO pos_app;

CREATE FUNCTION webhook_sale_completed() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    PERFORM enqueue_webhook_event(NEW.tenant_id, 'sale.completed', jsonb_build_object(
            'saleId', NEW.id, 'folio', NEW.folio, 'registerId', NEW.register_id, 'completedAt', NEW.completed_at,
            'subtotalCents', NEW.subtotal_cents, 'taxCents', NEW.tax_cents, 'totalCents', NEW.total_cents));
    RETURN NULL;
END
$$;

CREATE TRIGGER sale_webhook AFTER INSERT ON sale FOR EACH ROW EXECUTE FUNCTION webhook_sale_completed();

-- A stock change is a movement that is not a sale: an adjustment, a waste or a receipt. A sale already tells its lines.
CREATE FUNCTION webhook_stock_changed() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    PERFORM enqueue_webhook_event(NEW.tenant_id, 'stock.changed', jsonb_build_object(
            'productId', NEW.product_id, 'kind', NEW.type, 'quantityMilli', NEW.quantity_milli,
            'occurredAt', NEW.occurred_at));
    RETURN NULL;
END
$$;

CREATE FUNCTION webhook_stock_received() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    PERFORM enqueue_webhook_event(NEW.tenant_id, 'stock.changed', jsonb_build_object(
            'productId', NEW.product_id, 'kind', 'receipt', 'quantityMilli', NEW.quantity_milli,
            'occurredAt', NEW.occurred_at));
    RETURN NULL;
END
$$;

CREATE TRIGGER stock_movement_webhook AFTER INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION webhook_stock_changed();
CREATE TRIGGER stock_receipt_webhook AFTER INSERT ON stock_receipt FOR EACH ROW EXECUTE FUNCTION webhook_stock_received();

CREATE FUNCTION webhook_product_updated() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    PERFORM enqueue_webhook_event(NEW.tenant_id, 'product.updated', jsonb_build_object(
            'productId', NEW.id,
            'change', CASE WHEN TG_OP = 'INSERT' THEN 'created' WHEN NEW.deleted_at IS NOT NULL THEN 'deleted' ELSE 'updated' END,
            'name', NEW.name, 'status', NEW.status, 'unit', NEW.unit, 'unitPriceE4', NEW.unit_price_e4,
            'taxFactor', NEW.tax_factor, 'taxRateBp', NEW.tax_rate_bp));
    RETURN NULL;
END
$$;

CREATE TRIGGER product_created_webhook AFTER INSERT ON product FOR EACH ROW EXECUTE FUNCTION webhook_product_updated();
-- Only what a consumer sees: a new position in the change feed alone is not a change of the product.
CREATE TRIGGER product_updated_webhook AFTER UPDATE ON product FOR EACH ROW
    WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.status IS DISTINCT FROM NEW.status
        OR OLD.unit_price_e4 IS DISTINCT FROM NEW.unit_price_e4 OR OLD.tax_factor IS DISTINCT FROM NEW.tax_factor
        OR OLD.tax_rate_bp IS DISTINCT FROM NEW.tax_rate_bp OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
    EXECUTE FUNCTION webhook_product_updated();
