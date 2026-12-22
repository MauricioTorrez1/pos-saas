-- Links the first owner of a business to their Supabase Auth account (AUTH-05, ADR 0122).
-- Run it once per business in Supabase > SQL Editor, after inviting the owner in Authentication > Users.
-- Change only the three values below. Running it again changes nothing.
-- docs/despliegue-en-la-nube.md, step 20, explains every step. FirstOwnerSqlTest in services/core runs this file.
DO
$$
    DECLARE
        owner_email   text := 'CORREO_DEL_DUENO';
        owner_name    text := 'NOMBRE_DEL_DUENO';
        business_name text := 'Tlapalería';
        business      uuid;
        account       uuid;
        person        uuid;
    BEGIN
        -- The SQL Editor runs as postgres, which sees every business. A role bound by row-level security would see none.
        IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
            RAISE EXCEPTION 'Run this in the Supabase SQL Editor (as postgres): this role cannot see every business.';
        END IF;
        SELECT id INTO business FROM public.tenant WHERE lower(name) = lower(business_name);
        IF business IS NULL THEN
            RAISE EXCEPTION 'No business is called %. Create it first with StoreBootstrapCommand (step 14).', business_name;
        END IF;
        SELECT id INTO account FROM auth.users WHERE lower(email) = lower(owner_email);
        IF account IS NULL THEN
            RAISE EXCEPTION 'No Supabase account has that e-mail. Invite it first in Authentication > Users.';
        END IF;

        -- Pin the business for the rest of the transaction, like the core, so the defaults and policies use it.
        PERFORM set_config('app.tenant_id', business::text, true);

        IF EXISTS (SELECT 1 FROM public.auth_identity WHERE auth_user_id = account) THEN
            RAISE NOTICE 'That account is already linked; nothing changed.';
            RETURN;
        END IF;

        -- An owner the register already knows (with a PIN, no account yet) keeps their history; otherwise a new one.
        SELECT id INTO person FROM public.app_user
        WHERE role = 'owner' AND active AND idp_subject IS NULL
        ORDER BY created_at, id
        LIMIT 1;
        IF person IS NULL THEN
            person := public.uuid_v7();
            INSERT INTO public.app_user (id, tenant_id, display_name, role, idp_subject)
            VALUES (person, business, owner_name, 'owner', account::text);
        ELSE
            UPDATE public.app_user SET idp_subject = account::text, updated_at = now() WHERE id = person;
        END IF;

        INSERT INTO public.auth_identity (auth_user_id, tenant_id, app_user_id) VALUES (account, business, person);
        INSERT INTO public.audit_log (id, actor_id, action, entity_type, entity_id, new_value)
        VALUES (public.uuid_v7(), NULL, 'user.owner_linked', 'app_user', person, '{"by": "operator"}'::jsonb);
        RAISE NOTICE 'Owner linked. They can sign in to the panel now.';
    END
$$;
