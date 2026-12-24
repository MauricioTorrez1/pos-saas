-- SEC-01: nothing in schema public is reachable through the Supabase Data API (ADR 0129).
-- Supabase gives anon, authenticated and service_role every privilege on new objects of public, and its Data API
-- (PostgREST) exposes public with the publishable key. No part of this system uses that API: the register and the
-- panel talk to the core, and Supabase Auth runs as supabase_auth_admin. So the API roles lose everything here, and
-- the two infrastructure tables that had no row-level security get it, so a grant that slips back in still shows
-- no row. Plain PostgreSQL (local, CI) has none of these roles; every step checks pg_roles first.

-- The outbox of Spring Modulith (V3) holds serialized business events of every business. Only the core reads and
-- writes it, as pos_app, and the relay that completes publications works across businesses, so the policy names
-- the role instead of a tenant. The migration role and the backups keep working: they bypass row-level security.
ALTER TABLE event_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_publication FORCE ROW LEVEL SECURITY;
CREATE POLICY event_publication_core ON event_publication
    TO pos_app
    USING (true)
    WITH CHECK (true);

-- The history of Flyway gets row-level security in afterMigrate.sql: Flyway holds a lock on that table while a
-- migration runs, so an ALTER TABLE on it from here would wait forever.

-- The roles of the Data API lose every privilege in public, now and on objects created later by the roles that
-- create objects here: the migration role (current_user) and postgres, the role of the Supabase SQL editor.
DO
$$
    DECLARE
        api_role     text;
        creator_role text;
    BEGIN
        FOREACH api_role IN ARRAY ARRAY ['anon', 'authenticated', 'service_role']
            LOOP
                CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);

                EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', api_role);
                EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
                EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', api_role);
                EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', api_role);

                FOREACH creator_role IN ARRAY ARRAY [current_user::text, 'postgres']
                    LOOP
                        -- ALTER DEFAULT PRIVILEGES FOR ROLE needs membership in that role.
                        CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = creator_role)
                            OR NOT pg_has_role(current_user, creator_role, 'MEMBER');

                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %I',
                                       creator_role, api_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I',
                                       creator_role, api_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I',
                                       creator_role, api_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM %I', creator_role, api_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM %I', creator_role, api_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM %I', creator_role, api_role);
                    END LOOP;
            END LOOP;
    END
$$;
