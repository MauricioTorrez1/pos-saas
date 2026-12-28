-- F3-06: a paid web order becomes a sale and takes its stock from the ledger (ADR 0165).
--
-- The sale is an ordinary row of sale, sale_line and sale_payment, so every report, the branch stock, the public API and
-- the webhooks count it without a change. A sale needs a register, so each business gets one register of kind
-- 'storefront' (the online shop), created with its first web sale in the main branch. No device ever enrolls it.

ALTER TABLE register
    ADD COLUMN kind text NOT NULL DEFAULT 'device' CHECK (kind IN ('device', 'storefront'));

CREATE UNIQUE INDEX register_one_storefront_per_tenant ON register (tenant_id) WHERE kind = 'storefront';

-- A register never changes kind: its sales were counted as what it was.
CREATE FUNCTION keep_register_kind() RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF NEW.kind IS DISTINCT FROM OLD.kind THEN
        RAISE EXCEPTION 'a register never changes kind' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER register_kind_never_changes BEFORE UPDATE ON register FOR EACH ROW EXECUTE FUNCTION keep_register_kind();

-- The register of the online shop has no device: no credential and no enrollment code may point to it.
CREATE FUNCTION reject_storefront_register_target() RETURNS trigger
    LANGUAGE plpgsql AS
$$
DECLARE
    target uuid;
BEGIN
    -- Each table names the register in its own column; NEW only has the fields of its table.
    IF TG_TABLE_NAME = 'register_device' THEN
        target := NEW.register_id;
    ELSE
        target := NEW.target_register_id;
    END IF;
    IF target IS NOT NULL AND EXISTS (SELECT 1 FROM register r WHERE r.id = target AND r.kind = 'storefront') THEN
        RAISE EXCEPTION 'the register of the online shop is never enrolled on a device' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER register_device_not_storefront BEFORE INSERT OR UPDATE ON register_device
    FOR EACH ROW EXECUTE FUNCTION reject_storefront_register_target();
CREATE TRIGGER enrollment_code_not_storefront BEFORE INSERT OR UPDATE ON enrollment_code
    FOR EACH ROW EXECUTE FUNCTION reject_storefront_register_target();

-- The payment of a web sale: what the payment provider confirmed, with its reference. Never card data (ADR 0165).
ALTER TABLE sale_payment DROP CONSTRAINT sale_payment_method_check;
ALTER TABLE sale_payment ADD CONSTRAINT sale_payment_method_check
    CHECK (method IN ('cash', 'transfer', 'card', 'card_manual', 'account', 'layaway', 'points', 'web'));
-- A provider reference can be as long as web_order.payment_reference.
ALTER TABLE sale_payment DROP CONSTRAINT sale_payment_reference_check;
ALTER TABLE sale_payment ADD CONSTRAINT sale_payment_reference_check
    CHECK (reference IS NULL OR length(reference) <= 200);
