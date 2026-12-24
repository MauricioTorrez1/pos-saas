-- SEC-01 (ADR 0129): a Flyway callback, run after every migrate, once Flyway no longer locks its history table.
-- It cannot be a versioned migration: an ALTER TABLE on flyway_schema_history inside one waits on Flyway's own lock.
-- Row-level security without a policy hides the history from every role but its owner (the migration role, which
-- created it) and roles with BYPASSRLS, such as postgres in Supabase. It is not forced, so Flyway keeps working.
-- Running it again changes nothing.
ALTER TABLE flyway_schema_history ENABLE ROW LEVEL SECURITY;
