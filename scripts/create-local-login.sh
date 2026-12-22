#!/usr/bin/env bash
# Creates a local sign-in for the panel and the core (AUTH-06, ADR 0125): a confirmed account in the local
# Supabase Auth, a user of a business in app_user and the auth_identity link that the access token hook reads.
# Without a tenant id it creates a business named "Negocio local". The password is asked without echo and must
# meet the production policy: 12 or more characters with lower and upper case, digits and symbols.
# Needs the core profile running and the core started once, so its migrations (V32) exist.
# Usage: bash scripts/create-local-login.sh <email> <owner|manager|cashier> [tenant id]

set -euo pipefail

readonly AUTH_URL="http://127.0.0.1:54321/auth/v1"

email=${1:-}
role=${2:-}
tenant=${3:-}
if [[ -z "$email" || ! "$role" =~ ^(owner|manager|cashier)$ ]]; then
  echo "Usage: bash scripts/create-local-login.sh <email> <owner|manager|cashier> [tenant id]" >&2
  exit 2
fi
if [[ -n "$tenant" && ! "$tenant" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  echo "ERROR: the tenant id must be a lowercase UUID." >&2
  exit 2
fi
if [[ ! "$email" =~ ^[^\"\'[:space:]]+@[^\"\'[:space:]]+$ ]]; then
  echo "ERROR: that does not look like an e-mail address." >&2
  exit 2
fi
if [[ ! -f .env ]]; then
  echo "ERROR: .env is missing. Run: bash scripts/create-dev-env.sh" >&2
  exit 1
fi
service_role_key=$(sed -n 's/^SUPABASE_SERVICE_ROLE_KEY=//p' .env | head -n 1)

# A UUIDv7 in SQL, like the ids the core creates (PostgreSQL 16 has no uuidv7()).
readonly UUID7_SQL="encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3) from 1 for 6), 52, 1), 53, 1), 'hex')::uuid"

# Runs SQL as the superuser of the local PostgreSQL and prints the unaligned result.
# Arguments: $1 - SQL.
sql() {
  docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -qtA -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<<"$1"
}

if [[ "$(sql "SELECT to_regclass('public.auth_identity') IS NOT NULL")" != "t" ]]; then
  echo "ERROR: the core has not migrated yet. Start it once (./mvnw spring-boot:run in services/core)." >&2
  exit 1
fi

read -r -s -p "Password for $email: " password
echo
escaped=${password//\\/\\\\}
escaped=${escaped//\"/\\\"}
body=$(printf '{"email":"%s","password":"%s","email_confirm":true}' "$email" "$escaped")
reply=$(curl --silent --write-out '\n%{http_code}' -X POST "$AUTH_URL/admin/users" \
  -H "Authorization: Bearer $service_role_key" -H "Content-Type: application/json" -d @- <<<"$body")
unset password escaped body
status=${reply##*$'\n'}
reply=${reply%$'\n'*}
if [[ "$status" != "200" ]]; then
  echo "ERROR: Supabase Auth answered $status: $reply" >&2
  exit 1
fi
auth_user_id=$(sed -E 's/^\{"id":"([0-9a-f-]+)".*/\1/' <<<"$reply")

if [[ -z "$tenant" ]]; then
  tenant=$(sql "SELECT $UUID7_SQL")
  sql "INSERT INTO tenant (id, name) VALUES ('$tenant', 'Negocio local'); INSERT INTO branch (id, tenant_id, code, name) VALUES ($UUID7_SQL, '$tenant', 'MAIN', 'Matriz');"
  echo "Created the business $tenant."
fi
user_id=$(sql "SELECT $UUID7_SQL")
sql "INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject, active) VALUES ('$user_id', '$tenant', '$email', '$role', '$auth_user_id', true);
INSERT INTO auth_identity (auth_user_id, tenant_id, app_user_id) VALUES ('$auth_user_id', '$tenant', '$user_id');"
echo "Linked $email as $role of the business $tenant."
if [[ "$role" == "owner" ]]; then
  echo "An owner needs a second factor (aal2): enroll TOTP from the panel before calling the core."
fi
