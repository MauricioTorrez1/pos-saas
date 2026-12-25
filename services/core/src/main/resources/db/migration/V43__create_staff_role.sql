-- F4-07: the custom roles of a business (ADR 0142). The owner names a role, such as «Cajero de fin de semana», picks
-- its permissions from the catalog of the core (docs/permisos.md) and gives it to people of the business.
--
-- A custom role is always based on one of the two non-owner built-in roles (base_role). The base keeps the rules that
-- do not come from the permission table working as before: whose PIN a person may set, what the register lets it do
-- offline and the user_role claim of the token. The permissions of the person come from staff_role_permission.
--
-- The three built-in roles stay in the code (Permission, ADR 0042) as read-only templates: nothing of them is stored
-- here, so the people who already have one keep it without any data being moved.

CREATE TABLE staff_role
(
    id         uuid        PRIMARY KEY,
    tenant_id  uuid        NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    name       text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    base_role  text        NOT NULL CHECK (base_role IN ('manager', 'cashier')),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- The composite key lets app_user and staff_role_permission point to a role of their own business only.
    UNIQUE (tenant_id, id)
);

-- Two roles of one business cannot be told apart if they share a name.
CREATE UNIQUE INDEX staff_role_name_per_tenant ON staff_role (tenant_id, lower(btrim(name)));

ALTER TABLE staff_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_role FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_role_isolation ON staff_role
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- The permission ids are those of the Permission enum. The core refuses an unknown id or an owner-only one before
-- writing; a row whose id a later version removes is ignored when the permissions are read.
CREATE TABLE staff_role_permission
(
    tenant_id  uuid NOT NULL DEFAULT current_tenant_id() REFERENCES tenant (id),
    role_id    uuid NOT NULL,
    permission text NOT NULL CHECK (permission ~ '^[a-z]+(\.[a-z]+)+$'),
    PRIMARY KEY (role_id, permission),
    FOREIGN KEY (tenant_id, role_id) REFERENCES staff_role (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE staff_role_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_role_permission FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_role_permission_isolation ON staff_role_permission
    USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- A person with a custom role keeps its base in app_user.role. A role in use cannot be removed (RESTRICT): the owner
-- moves its people to another role first, so nobody is left without one.
ALTER TABLE app_user ADD COLUMN IF NOT EXISTS custom_role_id uuid;
ALTER TABLE app_user ADD CONSTRAINT app_user_custom_role_fk
    FOREIGN KEY (tenant_id, custom_role_id) REFERENCES staff_role (tenant_id, id) ON DELETE RESTRICT;
-- An owner never has a custom role: the owner holds every permission and is the one who shapes the others.
ALTER TABLE app_user ADD CONSTRAINT app_user_custom_role_not_owner CHECK (custom_role_id IS NULL OR role <> 'owner');
CREATE INDEX app_user_custom_role ON app_user (custom_role_id) WHERE custom_role_id IS NOT NULL;
