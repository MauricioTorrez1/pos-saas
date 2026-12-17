-- E1-78: a cash cut corrected by the owner, or voided and counted again (ADR 0112). The cut never changes: each revision is
-- its own row with the new count, the count it replaced, who, who approved and why, and the latest one wins. What the cut
-- expected, its sales and its cash movements never change. A correction keeps no bills and coins; a redo keeps its count.

CREATE TABLE cash_cut_revision
(
    tenant_id               uuid        NOT NULL DEFAULT current_tenant_id(),
    id                      uuid        NOT NULL,
    op_id                   uuid        NOT NULL,
    cut_id                  uuid        NOT NULL,
    kind                    text        NOT NULL CHECK (kind IN ('correction', 'redo')),
    counted_cash_cents      bigint      NOT NULL CHECK (counted_cash_cents >= 0),
    counted_card_cents      bigint      NOT NULL CHECK (counted_card_cents >= 0),
    counted_transfer_cents  bigint      NOT NULL CHECK (counted_transfer_cents >= 0),
    previous_cash_cents     bigint      NOT NULL,
    previous_card_cents     bigint      NOT NULL,
    previous_transfer_cents bigint      NOT NULL,
    denominations           jsonb,
    reason                  text        NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
    revised_by              uuid        NOT NULL,
    authorized_by           uuid        NOT NULL,
    revised_at              timestamptz NOT NULL,
    received_at             timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT cash_cut_revision_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT cash_cut_revision_op_unique UNIQUE (tenant_id, op_id),
    CONSTRAINT cash_cut_revision_keeps_bills_of_a_redo_only CHECK ((kind = 'redo') = (denominations IS NOT NULL)),
    CONSTRAINT cash_cut_revision_cut_fk FOREIGN KEY (tenant_id, cut_id) REFERENCES cash_cut (tenant_id, id)
);

CREATE INDEX cash_cut_revision_cut_idx ON cash_cut_revision (tenant_id, cut_id, revised_at DESC, id DESC);

ALTER TABLE cash_cut_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_cut_revision FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_cut_revision_isolation ON cash_cut_revision
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- Append-only: a wrong revision is fixed with another revision, never by editing one.
REVOKE UPDATE, DELETE, TRUNCATE ON cash_cut_revision FROM pos_app;
