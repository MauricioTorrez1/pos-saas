-- AUTH-02: Supabase Auth signs in the people of the panel (ADR 0115, ADR 0118). The token carries the business
-- (tenant_id) because a hook reads it from this bridge table each time Supabase issues or refreshes a token.

-- Supabase runs the hook as supabase_auth_admin. The role already exists there; plain PostgreSQL (local, CI)
-- gets a stand-in that cannot log in, so the same migration runs everywhere.
DO
$$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
            CREATE ROLE supabase_auth_admin NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
    END
$$;

-- The identity provider is no longer Keycloak, so the column says what it holds, not who issued it.
ALTER TABLE app_user RENAME COLUMN keycloak_subject TO idp_subject;
ALTER TABLE app_user RENAME CONSTRAINT app_user_keycloak_subject_unique TO app_user_idp_subject_unique;
COMMENT ON COLUMN app_user.idp_subject IS 'The sub claim of the identity provider token; NULL while the user only has a local PIN.';

-- One Supabase account belongs to one person of one business. There is no foreign key to auth.users: that schema
-- belongs to Supabase and does not exist in plain PostgreSQL. Removing an account removes its row (AUTH-05).
CREATE TABLE auth_identity
(
    auth_user_id uuid PRIMARY KEY,
    tenant_id    uuid        NOT NULL REFERENCES tenant (id),
    app_user_id  uuid        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT auth_identity_app_user_fk FOREIGN KEY (tenant_id, app_user_id) REFERENCES app_user (tenant_id, id),
    CONSTRAINT auth_identity_app_user_unique UNIQUE (app_user_id)
);

CREATE INDEX auth_identity_tenant_idx ON auth_identity (tenant_id);

ALTER TABLE auth_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_identity FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_identity_isolation ON auth_identity
    USING (tenant_id = current_tenant_id())
    WITH CHECK (tenant_id = current_tenant_id());

-- The hook has no business pinned: it is what finds the business. Only supabase_auth_admin may read every link,
-- and only to read; it cannot write here or touch any other table.
CREATE POLICY auth_identity_token_hook ON auth_identity
    FOR SELECT TO supabase_auth_admin
    USING (true);

-- The hook also needs the role and whether the person is still active, and nothing else of app_user.
CREATE POLICY app_user_token_hook ON app_user
    FOR SELECT TO supabase_auth_admin
    USING (true);

GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
-- The isolation policies call current_tenant_id() for every role, so the hook role must be able to run it.
GRANT EXECUTE ON FUNCTION current_tenant_id() TO supabase_auth_admin;
GRANT SELECT ON auth_identity TO supabase_auth_admin;
GRANT SELECT (id, tenant_id, role, active) ON app_user TO supabase_auth_admin;

-- Called by Supabase Auth before it signs an access token (Custom Access Token Hook). It fails closed:
--   * the claims of the event are kept, but a tenant_id or user_role already there is dropped, so only this
--     function decides them;
--   * an account without a link, or linked to an inactive person, gets an error and no token at all;
--   * any unexpected error (a user_id that is not a UUID, missing claims) aborts the token as well.
-- The core still rejects a token without tenant_id (ADR 0039), and reads the authorizing role from app_user.
CREATE FUNCTION public.custom_access_token_hook(event jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    STABLE
    SET search_path = ''
AS
$$
DECLARE
    claims    jsonb := event -> 'claims';
    tenant    uuid;
    user_role text;
BEGIN
    IF claims IS NULL OR jsonb_typeof(claims) <> 'object' THEN
        RAISE EXCEPTION 'custom_access_token_hook: the event has no claims object';
    END IF;

    SELECT i.tenant_id, u.role
    INTO tenant, user_role
    FROM public.auth_identity i
             JOIN public.app_user u ON u.tenant_id = i.tenant_id AND u.id = i.app_user_id
    WHERE i.auth_user_id = (event ->> 'user_id')::uuid
      AND u.active;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', jsonb_build_object(
                'http_code', 403,
                'message', 'This account is not linked to an active user of a business.'));
    END IF;

    claims := (claims - 'tenant_id' - 'user_role')
                  || jsonb_build_object('tenant_id', tenant::text, 'user_role', user_role);
    RETURN jsonb_build_object('claims', claims);
END;
$$;

-- Functions are executable by PUBLIC by default; only supabase_auth_admin may call this one. Supabase also has
-- anon, authenticated and service_role, which reach the database through its API, so they lose it explicitly.
REVOKE EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) TO supabase_auth_admin;
DO
$$
    DECLARE
        api_role text;
    BEGIN
        FOREACH api_role IN ARRAY ARRAY ['anon', 'authenticated', 'service_role']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
                    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) FROM %I', api_role);
                    EXECUTE format('REVOKE ALL ON TABLE public.auth_identity FROM %I', api_role);
                END IF;
            END LOOP;
    END
$$;
