-- F2-03: invoices paid later (PPD) and their payment complements (ADR 0095, RF-058).

-- How the invoice is paid: PUE in one payment when it is issued, PPD later in one or more payments.
ALTER TABLE invoice
    ADD COLUMN payment_method text NOT NULL DEFAULT 'PUE' CHECK (payment_method IN ('PUE', 'PPD'));

-- One CFDI of type P per payment received against a PPD invoice. The id is the idempotency key the client sends
-- (a UUIDv7), so sending the same payment again never stamps a second complement. Same attempt state machine as
-- invoice (ADR 0050) and the same cancellation columns (ADR 0082), so CancellationService handles it too.
-- What is still owed is not stored: it is the invoice total minus the live payments (pending or stamped, and not
-- cancelled), always computed.
CREATE TABLE invoice_payment
(
    tenant_id                    uuid        NOT NULL DEFAULT current_tenant_id(),
    id                           uuid        NOT NULL,
    invoice_id                   uuid        NOT NULL,
    -- SAT NumParcialidad: 1 for the first live payment of the invoice, and so on.
    installment                  integer     NOT NULL CHECK (installment >= 1),
    amount_cents                 bigint      NOT NULL CHECK (amount_cents >= 1),
    -- SAT ImpSaldoAnt: what was owed before this payment.
    previous_balance_cents       bigint      NOT NULL,
    payment_form                 text        NOT NULL CHECK (payment_form ~ '^[0-9]{2}$' AND payment_form <> '99'),
    paid_at                      timestamptz NOT NULL,
    status                       text        NOT NULL CHECK (status IN ('pending', 'stamped', 'failed')),
    provider_invoice_id          text,
    fiscal_uuid                  uuid,
    error_code                   text CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{3,64}$'),
    provider_http_status         integer,
    attempts                     integer     NOT NULL DEFAULT 1 CHECK (attempts >= 1),
    attempt_started_at           timestamptz NOT NULL DEFAULT now(),
    requested_by                 uuid,
    created_at                   timestamptz NOT NULL DEFAULT now(),
    updated_at                   timestamptz NOT NULL DEFAULT now(),
    stamped_at                   timestamptz,
    cancellation_status          text CHECK (cancellation_status IN ('requested', 'pending', 'accepted', 'rejected', 'failed')),
    cancellation_motive          text CHECK (cancellation_motive IN ('02', '03')),
    cancellation_substitute_uuid uuid,
    cancellation_error_code      text CHECK (cancellation_error_code IS NULL OR cancellation_error_code ~ '^[a-z_]{3,64}$'),
    cancellation_requested_by    uuid,
    cancellation_requested_at    timestamptz,
    cancellation_updated_at      timestamptz,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT invoice_payment_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT invoice_payment_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id),
    CONSTRAINT invoice_payment_within_balance CHECK (amount_cents <= previous_balance_cents),
    CONSTRAINT invoice_payment_stamped_iff_fiscal_uuid
        CHECK ((status = 'stamped') = (fiscal_uuid IS NOT NULL AND provider_invoice_id IS NOT NULL))
);

CREATE INDEX invoice_payment_invoice_idx ON invoice_payment (tenant_id, invoice_id);
CREATE UNIQUE INDEX invoice_payment_fiscal_uuid_idx ON invoice_payment (tenant_id, fiscal_uuid) WHERE fiscal_uuid IS NOT NULL;
-- Two live payments never share an installment number. A cancelled one frees its number for the payment that
-- replaces it; a failed one is renumbered when it is sent again.
CREATE UNIQUE INDEX invoice_payment_live_installment_idx ON invoice_payment (tenant_id, invoice_id, installment)
    WHERE status IN ('pending', 'stamped') AND cancellation_status IS DISTINCT FROM 'accepted';

ALTER TABLE invoice_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payment FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_payment_isolation ON invoice_payment
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
