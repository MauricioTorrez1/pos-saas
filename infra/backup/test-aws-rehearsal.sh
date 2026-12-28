#!/usr/bin/env bash
# Rehearsal of the move from Supabase to RDS (ADR 0168, docs/migrar-a-aws.md), with the same tools image, backup
# format and restore script as the daily backup (ADR 0083, ADR 0125):
#   1. A "Supabase" PostgreSQL 17: migrated by Flyway, with the auth schema of Supabase Auth, a business and an
#      owner account linked to it.
#   2. create-backup.sh, as the cutover does after the registers stop syncing.
#   3. An "RDS" PostgreSQL 17 stand-in: the restore runs as pos_master, a role that owns the database and may create
#      roles but is NOT a superuser and has NO BYPASSRLS, like the master user of RDS. SKIP_AUTH_RESTORE=1, because
#      the accounts stay in Supabase Auth.
#   4. Same rows, policies, Flyway history and FORCE ROW LEVEL SECURITY in public; no auth schema in the target.
#   5. Flyway, run again on the target as pos_master, finds nothing to apply: later releases continue from there.
#   6. pos_app sees no business without naming one, and sees exactly its own when it does (RLS survived).
# It prints how long the restore took, the number used to plan the window of the cutover.
# Usage: infra/backup/test-aws-rehearsal.sh. Needs only Docker. Everything is removed on exit.

set -euo pipefail
# Git Bash on Windows rewrites arguments such as /work into Windows paths before Docker sees them.
export MSYS_NO_PATHCONV=1

readonly POSTGRES_IMAGE="postgres:17.12@sha256:87c8b42f423b45d5247e6aa8fdb2e7762fec164c68a50fe3eb07e7bfcaf4dbcf"
readonly FLYWAY_IMAGE="flyway/flyway:12.11.0@sha256:455c23d438811c27415f2c28052d0cc4494665a313b6faa41a7ece5242c24f10"
readonly AUTH_IMAGE="supabase/auth:v2.200.0@sha256:d802683e59043f37d2e08be01cdbdc496f0003d971b0baff6963060180cc601e"
readonly TOOLS_IMAGE="pos-backup-tools:rehearsal"
readonly NETWORK="pos-aws-rehearsal-$$"
readonly SUPABASE="pos-rehearsal-supabase-$$"
readonly RDS="pos-rehearsal-rds-$$"
# Throwaway passwords of two databases that live for a minute and are reachable only from this network.
readonly PASSWORD="rehearsal-$$"
readonly MASTER_PASSWORD="master-$$"
readonly TENANT_ID="019a0000-0000-7000-8000-000000000001"

native_path() {
  (cd "$1" && { pwd -W 2>/dev/null || pwd; })
}

SCRIPT_DIR="$(native_path "$(dirname "$0")")"
readonly SCRIPT_DIR
readonly MIGRATIONS_DIR="$SCRIPT_DIR/../../services/core/src/main/resources/db/migration"
readonly AUTH_SETUP_FILE="$SCRIPT_DIR/../compose/supabase-auth/setup-database.sql"
WORK_DIR="$(native_path "$(mktemp -d)")"
readonly WORK_DIR
chmod 777 "$WORK_DIR"

cleanup() {
  docker rm --force "$SUPABASE" "$RDS" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

fail() {
  echo "Rehearsal failed: $*" >&2
  exit 1
}

start_database() {
  local name="$1"
  docker run --detach --name "$name" --network "$NETWORK" --env POSTGRES_PASSWORD="$PASSWORD" \
    "$POSTGRES_IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    docker exec "$name" pg_isready --host=127.0.0.1 --username=postgres >/dev/null 2>&1 && return 0
    sleep 1
  done
  fail "PostgreSQL ${name} did not become ready."
}

# Runs SQL as the container superuser.
sql() {
  local name="$1" query="$2"
  docker exec "$name" psql --username=postgres --no-psqlrc --tuples-only --no-align --set=ON_ERROR_STOP=1 \
    --command="$query"
}

# Runs SQL over TCP as another role, as the core or the master user of RDS would connect.
sql_as() {
  local name="$1" role="$2" password="$3" query="$4"
  docker exec --env PGPASSWORD="$password" "$name" psql --host=127.0.0.1 --username="$role" --dbname=postgres \
    --no-psqlrc --tuples-only --no-align --set=ON_ERROR_STOP=1 --command="$query"
}

tools() {
  local host="$1" user="$2" password="$3"
  shift 3
  docker run --rm --network "$NETWORK" --volume "$WORK_DIR:/work" \
    --env PGHOST="$host" --env PGUSER="$user" --env PGPASSWORD="$password" --env PGDATABASE=postgres \
    --env AGE_RECIPIENTS_FILE=/work/recipients.txt --env AGE_IDENTITY_FILE=/work/identity.key \
    --env SKIP_AUTH_RESTORE=1 "$TOOLS_IMAGE" "$@"
}

flyway_migrate() {
  local host="$1" user="$2" password="$3"
  docker run --rm --network "$NETWORK" --volume "$(native_path "$MIGRATIONS_DIR"):/flyway/sql:ro" \
    --env FLYWAY_PASSWORD="$password" "$FLYWAY_IMAGE" \
    -url="jdbc:postgresql://${host}:5432/postgres" -user="$user" -outputType=json migrate
}

# Rows per table of public, its policies, its migrations and its forced RLS: what must survive the move.
fingerprint() {
  local name="$1" table
  for table in $(sql "$name" "select tablename from pg_tables where schemaname = 'public' order by 1"); do
    echo "${table}=$(sql "$name" "select count(*) from public.\"${table}\"")"
  done
  sql "$name" "select tablename || ':' || policyname from pg_policies where schemaname = 'public' order by 1"
  sql "$name" "select version || ':' || checksum from flyway_schema_history order by installed_rank"
  sql "$name" "select relname || ':' || relrowsecurity || ':' || relforcerowsecurity from pg_class c
               join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1"
}

docker build --quiet --tag "$TOOLS_IMAGE" "$SCRIPT_DIR" >/dev/null
docker network create "$NETWORK" >/dev/null
start_database "$SUPABASE"
start_database "$RDS"

# --- 1. The Supabase side ---------------------------------------------------------------------------------
docker cp "$AUTH_SETUP_FILE" "$SUPABASE:/tmp/setup-database.sql"
docker exec "$SUPABASE" psql --username=postgres --quiet --set=auth_db_password="$PASSWORD" \
  --file=/tmp/setup-database.sql >/dev/null
docker run --rm --network "$NETWORK" --env GOTRUE_DB_DRIVER=postgres \
  --env GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:${PASSWORD}@${SUPABASE}:5432/postgres?sslmode=disable" \
  --env GOTRUE_JWT_SECRET="$PASSWORD" --env API_EXTERNAL_URL=http://localhost --env GOTRUE_SITE_URL=http://localhost \
  "$AUTH_IMAGE" auth migrate >/dev/null 2>&1
flyway_migrate "$SUPABASE" postgres "$PASSWORD" >/dev/null

sql "$SUPABASE" "
  insert into tenant (id, name) values ('${TENANT_ID}', 'Tlapalería de prueba');
  insert into tenant (id, name) values ('019a0000-0000-7000-8000-000000000002', 'Heladería de prueba');
  insert into branch (tenant_id, code, name) values ('${TENANT_ID}', 'MATRIZ', 'Matriz');
  insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values ('019a0000-0000-7000-8000-0000000000a1', 'authenticated', 'authenticated', 'owner@pos.test',
          '\$2a\$10\$abcdefghijklmnopqrstuuJ5Qd0x1rR9bVQpQm6QbqHnU5yH7h1nS', now(), now(), now());
  insert into app_user (id, tenant_id, display_name, role, idp_subject, active)
  values ('019a0000-0000-7000-8000-0000000000c1', '${TENANT_ID}', 'Dueño', 'owner',
          '019a0000-0000-7000-8000-0000000000a1', true);
  insert into auth_identity (auth_user_id, tenant_id, app_user_id)
  values ('019a0000-0000-7000-8000-0000000000a1', '${TENANT_ID}', '019a0000-0000-7000-8000-0000000000c1');
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  grant usage on schema public to anon, authenticated, service_role;" >/dev/null

# --- 2. The backup of the cutover -------------------------------------------------------------------------
tools "$SUPABASE" postgres "$PASSWORD" age-keygen --output=/work/identity.key 2>/dev/null
tools "$SUPABASE" postgres "$PASSWORD" sh -c 'age-keygen -y /work/identity.key > /work/recipients.txt'
tools "$SUPABASE" postgres "$PASSWORD" create-backup.sh /work/backup.dump.age
backup_bytes="$(wc -c <"$WORK_DIR/backup.dump.age")"

# --- 3. The RDS stand-in: a master user that is neither superuser nor BYPASSRLS ---------------------------
sql "$RDS" "
  create role pos_master login createdb createrole nosuperuser nobypassrls password '${MASTER_PASSWORD}';
  alter database postgres owner to pos_master;" >/dev/null
[ "$(sql "$RDS" "select rolsuper or rolbypassrls from pg_roles where rolname = 'pos_master'")" = "f" ] \
  || fail "pos_master must not be a superuser nor bypass RLS."

started_at="$(date +%s)"
tools "$RDS" pos_master "$MASTER_PASSWORD" restore-backup.sh /work/backup.dump.age
restore_seconds=$(($(date +%s) - started_at))

# --- 4. Same public, no accounts --------------------------------------------------------------------------
fingerprint "$SUPABASE" >"$WORK_DIR/supabase.txt"
fingerprint "$RDS" >"$WORK_DIR/rds.txt"
diff "$WORK_DIR/supabase.txt" "$WORK_DIR/rds.txt" || fail "public on RDS differs from public on Supabase."
grep -q '^tenant=2$' "$WORK_DIR/rds.txt" || fail "the businesses did not come back."
grep -q '^auth_identity=1$' "$WORK_DIR/rds.txt" || fail "the link of the owner to Supabase Auth did not come back."
[ "$(sql "$RDS" "select to_regclass('auth.users') is null")" = "t" ] \
  || fail "the accounts must stay in Supabase Auth, not move to RDS."

# --- 5. Flyway continues from the restored history --------------------------------------------------------
migrate_output="$(flyway_migrate "$RDS" pos_master "$MASTER_PASSWORD")"
grep -q '"migrationsExecuted" *: *0' <<<"$migrate_output" \
  || fail "Flyway applied migrations on the restored database: ${migrate_output}"

# --- 6. RLS holds for the core's role ---------------------------------------------------------------------
sql_as "$RDS" pos_master "$MASTER_PASSWORD" "alter role pos_app password '${PASSWORD}'" >/dev/null
[ "$(sql_as "$RDS" pos_app "$PASSWORD" "select count(*) from tenant")" = "0" ] \
  || fail "pos_app read businesses without naming one: RLS did not survive."
own="$(sql_as "$RDS" pos_app "$PASSWORD" "begin; select set_config('app.tenant_id', '${TENANT_ID}', true);
  select count(*) from tenant; commit;" | grep -E "^[0-9]+$" | tail -n 1)"
[ "$own" = "1" ] || fail "pos_app saw ${own} businesses after naming one, not exactly its own."

echo "AWS rehearsal passed: $(grep -c '=' "$WORK_DIR/rds.txt") tables restored as a non-superuser in" \
  "${restore_seconds} s from a ${backup_bytes}-byte backup; Flyway up to date; RLS holds; accounts stay in Supabase."
