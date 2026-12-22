-- Prepares plain PostgreSQL for supabase/auth (GoTrue), the way a Supabase project already is (AUTH-06, ADR 0125).
-- Run by the supabase-auth-db service of Compose and by the core's Testcontainers tests, with psql:
--   psql -v auth_db_password=<password> -f setup-database.sql
-- It is idempotent: it runs on every start, so it also fixes a volume created before AUTH-06.

\set ON_ERROR_STOP on

DO
$$
    BEGIN
        -- GoTrue's migrations grant SELECT on the auth tables to postgres, the superuser of a Supabase project.
        -- Here the superuser has another name, so postgres is a stand-in that cannot log in.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
            CREATE ROLE postgres NOLOGIN;
        END IF;
        -- The V32 migration of the core may have created it already, without login, for the token hook.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
            CREATE ROLE supabase_auth_admin NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
    END
$$;

-- GoTrue logs in as supabase_auth_admin, as on Supabase. NOINHERIT and no BYPASSRLS: it reads the core's tables only
-- through the policies of V32.
ALTER ROLE supabase_auth_admin WITH LOGIN NOINHERIT PASSWORD :'auth_db_password';
ALTER ROLE supabase_auth_admin SET search_path = auth;

-- GoTrue creates its tables, but not the schema.
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION supabase_auth_admin;
