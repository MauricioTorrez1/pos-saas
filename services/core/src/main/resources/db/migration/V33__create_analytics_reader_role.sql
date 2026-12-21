-- F5-01: the role the analytics service reads the core with (ADR 0119).
-- Read-only, no superuser, no BYPASSRLS, not the owner of any table: every query runs in a transaction that pins
-- app.tenant_id exactly like the core does, so row-level security shows one business at a time and nothing without it.
-- The password is never stored in a migration; the owner sets it with ALTER ROLE pos_analytics PASSWORD '...'.
DO
$$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_analytics') THEN
            CREATE ROLE pos_analytics LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION;
        END IF;
    END
$$;

-- Even a statement that slips through starts read-only; the service also opens every transaction READ ONLY.
ALTER ROLE pos_analytics SET default_transaction_read_only = on;
-- A runaway analytical query must never hold the shared free-tier database.
ALTER ROLE pos_analytics SET statement_timeout = '60s';

GRANT USAGE ON SCHEMA public TO pos_analytics;

-- Only the tables the sales, catalog and inventory ledger of the analysis come from. No default privileges: a new
-- table is invisible to analytics until a migration grants it on purpose.
GRANT SELECT ON sale, sale_line, sale_return, sale_return_line, sale_day_move, product, stock_receipt, stock_movement
    TO pos_analytics;

-- A return has no time of its own: its moment is the one of its operation. Only those columns, never the raw payload.
GRANT SELECT (tenant_id, op_id, occurred_at) ON sync_operation TO pos_analytics;
