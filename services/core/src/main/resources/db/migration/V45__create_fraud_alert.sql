-- F4-09: fraud alerts for the owner (ADR 0146). A few explainable rules look at what the registers already upload
-- (returns, cash cuts, price changes, the moment of every sale) and compare each person with the business's own usual
-- numbers. What they find is stored here for the owner to review; nothing in the sales changes.

-- What the owner chose for each rule. One row per business, created the first time the owner changes something; a
-- business without a row uses the defaults, which the code also knows. The bounds keep a rule from flooding the owner.
CREATE TABLE fraud_alert_setting
(
    tenant_id                   uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    return_spike_enabled        boolean     NOT NULL DEFAULT true,
    -- Fewer returns than this in 7 days never fire, however unusual.
    return_spike_min_count      integer     NOT NULL DEFAULT 3 CHECK (return_spike_min_count BETWEEN 1 AND 100),
    -- How many times the usual weekly returns of the person, in percent (300 = three times).
    return_spike_multiplier_pct integer     NOT NULL DEFAULT 300 CHECK (return_spike_multiplier_pct BETWEEN 150 AND 2000),
    cut_shortage_enabled        boolean     NOT NULL DEFAULT true,
    -- A cut short by less cash than this is not counted as a shortage.
    cut_shortage_min_cents      bigint      NOT NULL DEFAULT 5000 CHECK (cut_shortage_min_cents BETWEEN 100 AND 10000000),
    -- How many short cuts of the same person in 14 days fire.
    cut_shortage_min_count      integer     NOT NULL DEFAULT 3 CHECK (cut_shortage_min_count BETWEEN 2 AND 30),
    price_drop_enabled          boolean     NOT NULL DEFAULT true,
    -- The drop, in percent of the previous price, that fires when the owner did not authorize it.
    price_drop_min_pct          integer     NOT NULL DEFAULT 30 CHECK (price_drop_min_pct BETWEEN 5 AND 95),
    off_hours_enabled           boolean     NOT NULL DEFAULT true,
    -- An hour of the day with less than this share of the sales, in basis points (100 = 1 %), is unusual.
    off_hours_max_share_bp      integer     NOT NULL DEFAULT 100 CHECK (off_hours_max_share_bp BETWEEN 10 AND 1000),
    -- At most this many new alerts per business day, whatever the rules find.
    daily_cap                   integer     NOT NULL DEFAULT 10 CHECK (daily_cap BETWEEN 1 AND 100),
    -- Send the new alerts to the owner e-mail of the cut reports (ADR 0052).
    email_enabled               boolean     NOT NULL DEFAULT true,
    updated_by                  uuid,
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id)
);

CREATE TABLE fraud_alert
(
    id              uuid PRIMARY KEY     DEFAULT uuid_v7(),
    tenant_id       uuid        NOT NULL DEFAULT current_tenant_id(),
    rule            text        NOT NULL CHECK (rule IN ('return_spike', 'cut_shortage', 'price_drop', 'off_hours')),
    -- Who or what the alert is about: a person, a price change or a day. With the rule it decides the cool-down.
    subject_key     text        NOT NULL CHECK (length(subject_key) BETWEEN 1 AND 100),
    -- The same finding is stored once, even when two evaluations run at the same time.
    dedupe_key      text        NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
    -- The person involved, when there is one.
    user_id         uuid,
    summary         text        NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
    -- Why it fired, in plain Spanish, with the numbers of the business it was compared with.
    explanation     text        NOT NULL CHECK (length(explanation) BETWEEN 1 AND 2000),
    -- The sales, returns, cuts or price changes involved, so the panel can show and link them.
    evidence        jsonb       NOT NULL,
    business_date   date        NOT NULL,
    detected_at     timestamptz NOT NULL DEFAULT now(),
    status          text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'dismissed')),
    resolved_by     uuid,
    resolved_at     timestamptz,
    resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 500),
    emailed_at      timestamptz,
    CONSTRAINT fraud_alert_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT fraud_alert_dedupe_unique UNIQUE (tenant_id, dedupe_key),
    CONSTRAINT fraud_alert_resolved_iff_not_open CHECK ((status = 'open') = (resolved_at IS NULL))
);

CREATE INDEX fraud_alert_status_idx ON fraud_alert (tenant_id, status, detected_at DESC);
CREATE INDEX fraud_alert_subject_idx ON fraud_alert (tenant_id, rule, subject_key, detected_at DESC);
CREATE INDEX fraud_alert_day_idx ON fraud_alert (tenant_id, business_date);

DO
$$
    DECLARE
        alert_table text;
    BEGIN
        FOREACH alert_table IN ARRAY ARRAY ['fraud_alert_setting', 'fraud_alert']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', alert_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', alert_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               alert_table || '_isolation', alert_table);
            END LOOP;
    END
$$;

-- An alert is reviewed, never erased: what the rules found stays as evidence even when the owner dismisses it.
REVOKE DELETE, TRUNCATE ON fraud_alert FROM pos_app;
