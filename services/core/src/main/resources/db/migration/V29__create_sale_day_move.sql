-- E1-74: a charged sale moved to another business day (ADR 0107), for a sale rung up on the wrong day, such as a sale of
-- today captured while recording yesterday. The sale is never edited: the move is its own row, and the day a sale counts
-- on is the to_date of its latest move, else its business_date, else its local day. Its money stays in the cash session
-- that charged it, so no cut changes.

CREATE TABLE sale_day_move
(
    tenant_id     uuid        NOT NULL DEFAULT current_tenant_id(),
    id            uuid        NOT NULL,
    op_id         uuid        NOT NULL,
    sale_id       uuid        NOT NULL,
    from_date     date        NOT NULL,
    to_date       date        NOT NULL,
    moved_by      uuid        NOT NULL,
    authorized_by uuid        NOT NULL,
    reason        text        NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
    occurred_at   timestamptz NOT NULL,
    received_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT sale_day_move_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT sale_day_move_changes_the_day CHECK (from_date <> to_date)
);

CREATE INDEX sale_day_move_sale_idx ON sale_day_move (tenant_id, sale_id, occurred_at DESC, id DESC);

ALTER TABLE sale_day_move ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_day_move FORCE ROW LEVEL SECURITY;
CREATE POLICY sale_day_move_isolation ON sale_day_move
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- Append-only: a wrong move is undone with another move, never by editing one.
REVOKE UPDATE, DELETE, TRUNCATE ON sale_day_move FROM pos_app;
