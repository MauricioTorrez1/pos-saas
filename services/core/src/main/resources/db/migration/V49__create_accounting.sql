-- F5-12, F5-13 and F5-14: the chart of accounts of each business, its journal and its accounting settings (ADR 0150).
-- The journal is a ledger: entries and lines are only added, and a deferred trigger refuses to commit an entry whose
-- debits and credits differ. A correction is a new entry that reverses another one.

-- The chart of accounts. Level 1 are the summary accounts (cuentas de mayor), level 2 the accounts entries post to.
-- The type and the nature come from the SAT grouping code (código agrupador, Anexo 24), never typed by hand.
CREATE TABLE ledger_account
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id(),
    id         uuid        NOT NULL DEFAULT uuid_v7(),
    -- The account number of the business (NumCta in the SAT XML).
    number     text        NOT NULL CHECK (number ~ '^[0-9]{1,10}(\.[0-9]{1,10}){0,3}$'),
    name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    sat_code   text        NOT NULL CHECK (sat_code ~ '^[1-7][0-9]{2}(\.[0-9]{2})?$'),
    level      smallint    NOT NULL CHECK (level IN (1, 2)),
    parent_id  uuid,
    type       text        NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'revenue_deduction', 'cost',
                                                    'expense', 'financial_expense', 'financial_income', 'other_expense',
                                                    'other_income')),
    nature     char(1)     NOT NULL CHECK (nature IN ('D', 'A')),
    -- The accounts the automatic entries post to; null for the ones the owner added.
    system_key text CHECK (system_key IS NULL OR system_key ~ '^[a-z0-9_]{1,40}$'),
    active     boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT ledger_account_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT ledger_account_number_unique UNIQUE (tenant_id, number),
    CONSTRAINT ledger_account_system_key_unique UNIQUE (tenant_id, system_key),
    CONSTRAINT ledger_account_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES ledger_account (tenant_id, id),
    CONSTRAINT ledger_account_level_and_parent CHECK ((level = 1) = (parent_id IS NULL)),
    CONSTRAINT ledger_account_level_and_code CHECK ((level = 1) = (sat_code !~ '\.'))
);

-- An entry (póliza). Automatic entries carry what made them; one origin has at most one entry.
CREATE TABLE journal_entry
(
    tenant_id         uuid        NOT NULL DEFAULT current_tenant_id(),
    id                uuid        NOT NULL DEFAULT uuid_v7(),
    -- Consecutive per business, assigned under the lock of the business (ADR 0150).
    number            bigint      NOT NULL CHECK (number >= 1),
    entry_date        date        NOT NULL,
    -- The SAT kinds of entry: income (1), expense (2) and journal (3).
    kind              text        NOT NULL CHECK (kind IN ('income', 'expense', 'journal')),
    source_type       text        NOT NULL CHECK (source_type IN ('cash_cut', 'cash_cut_revision', 'account_payment',
                                                                  'purchase_receipt', 'supplier_payment', 'manual',
                                                                  'reversal')),
    source_id         uuid,
    description       text        NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
    -- What the automatic entry could not value, such as sold lines without a known cost.
    note              text CHECK (note IS NULL OR length(note) <= 500),
    reverses_entry_id uuid,
    created_by        uuid,
    created_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT journal_entry_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT journal_entry_number_unique UNIQUE (tenant_id, number),
    CONSTRAINT journal_entry_source_unique UNIQUE (tenant_id, source_type, source_id),
    CONSTRAINT journal_entry_reversed_once UNIQUE (tenant_id, reverses_entry_id),
    CONSTRAINT journal_entry_reverses_fk FOREIGN KEY (tenant_id, reverses_entry_id) REFERENCES journal_entry (tenant_id, id),
    CONSTRAINT journal_entry_source_shape CHECK (
        (source_type = 'manual' AND source_id IS NULL AND reverses_entry_id IS NULL)
            OR (source_type = 'reversal' AND source_id IS NULL AND reverses_entry_id IS NOT NULL)
            OR (source_type NOT IN ('manual', 'reversal') AND source_id IS NOT NULL AND reverses_entry_id IS NULL))
);

CREATE INDEX journal_entry_date_idx ON journal_entry (tenant_id, entry_date, number);

CREATE TABLE journal_line
(
    tenant_id    uuid    NOT NULL DEFAULT current_tenant_id(),
    id           uuid    NOT NULL DEFAULT uuid_v7(),
    entry_id     uuid    NOT NULL,
    line_number  integer NOT NULL CHECK (line_number >= 1),
    account_id   uuid    NOT NULL,
    debit_cents  bigint  NOT NULL CHECK (debit_cents >= 0),
    credit_cents bigint  NOT NULL CHECK (credit_cents >= 0),
    description  text    NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT journal_line_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT journal_line_number_unique UNIQUE (tenant_id, entry_id, line_number),
    -- One side only, never zero.
    CONSTRAINT journal_line_one_side CHECK ((debit_cents > 0) <> (credit_cents > 0)),
    CONSTRAINT journal_line_entry_fk FOREIGN KEY (tenant_id, entry_id) REFERENCES journal_entry (tenant_id, id),
    CONSTRAINT journal_line_account_fk FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_account (tenant_id, id)
);

CREATE INDEX journal_line_account_idx ON journal_line (tenant_id, account_id);

-- What the SAT XML needs and the core does not know otherwise.
CREATE TABLE accounting_setting
(
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    rfc        text CHECK (rfc IS NULL OR rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

-- An entry commits only when its debits equal its credits. Deferred to the end of the transaction, so the lines of an
-- entry can be inserted one by one.
CREATE FUNCTION journal_entry_must_balance() RETURNS trigger
    LANGUAGE plpgsql AS
$$
DECLARE
    difference bigint;
BEGIN
    SELECT COALESCE(sum(debit_cents), 0) - COALESCE(sum(credit_cents), 0) INTO difference
    FROM journal_line WHERE tenant_id = NEW.tenant_id AND entry_id = NEW.entry_id;
    IF difference <> 0 THEN
        RAISE EXCEPTION 'journal entry % does not balance by % cents', NEW.entry_id, difference
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER journal_line_balances AFTER INSERT ON journal_line
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_entry_must_balance();

-- Entries and lines are a ledger: never edited, never removed (reject_modification comes from V5).
CREATE TRIGGER journal_entry_append_only BEFORE UPDATE OR DELETE ON journal_entry
    FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER journal_line_append_only BEFORE UPDATE OR DELETE ON journal_line
    FOR EACH ROW EXECUTE FUNCTION reject_modification();

DO
$$
    DECLARE
        accounting_table text;
    BEGIN
        FOREACH accounting_table IN ARRAY ARRAY ['ledger_account', 'journal_entry', 'journal_line', 'accounting_setting']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', accounting_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', accounting_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               accounting_table || '_isolation', accounting_table);
            END LOOP;
    END
$$;

-- An account with entries is deactivated, never removed.
REVOKE DELETE, TRUNCATE ON ledger_account, journal_entry, journal_line FROM pos_app;
