#!/usr/bin/env bash
# Proves that a backup can be restored (ADR 0083), with the same tools image the daily backup uses:
#   1. A source PostgreSQL 17 migrated by Flyway and by Supabase Auth ("auth migrate", the same image as
#      Compose), seeded with a business, a branch, an account with its identity and TOTP factor, and its link.
#   2. create-backup.sh with a throwaway age key.
#   3. restore-backup.sh into a second, empty PostgreSQL 17 where Supabase Auth has only created its schema,
#      as in a new Supabase project.
#   4. The same row count in every table, the same RLS policies, the same Flyway history, the same accounts
#      (password hash and TOTP secret included), and the application role still unable to read a business
#      without setting it (RLS survived the restore).
# Usage: infra/backup/test-round-trip.sh. Needs only Docker. Everything is removed on exit.

set -euo pipefail
# Git Bash on Windows rewrites arguments such as /work into Windows paths before Docker sees them.
export MSYS_NO_PATHCONV=1

readonly POSTGRES_IMAGE="postgres:17.12@sha256:87c8b42f423b45d5247e6aa8fdb2e7762fec164c68a50fe3eb07e7bfcaf4dbcf"
readonly FLYWAY_IMAGE="flyway/flyway:12.11.0@sha256:455c23d438811c27415f2c28052d0cc4494665a313b6faa41a7ece5242c24f10"
readonly AUTH_IMAGE="supabase/auth:v2.200.0@sha256:d802683e59043f37d2e08be01cdbdc496f0003d971b0baff6963060180cc601e"
readonly TOOLS_IMAGE="pos-backup-tools:test"
readonly NETWORK="pos-backup-test-$$"
readonly SOURCE="pos-backup-source-$$"
readonly TARGET="pos-backup-target-$$"
readonly LEGACY="pos-backup-legacy-$$"
# Throwaway password of two databases that live for a minute and are reachable only from this network.
readonly PASSWORD="round-trip-$$"

# Docker on Windows (Git Bash) needs C:/... paths; on Linux pwd -W does not exist and pwd is used.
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
  docker rm --force "$SOURCE" "$TARGET" "$LEGACY" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

start_database() {
  local name="$1"
  docker run --detach --name "$name" --network "$NETWORK" --env POSTGRES_PASSWORD="$PASSWORD" \
    "$POSTGRES_IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    docker exec "$name" pg_isready --host=127.0.0.1 --username=postgres >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "PostgreSQL ${name} did not become ready." >&2
  return 1
}

# Gives a database the auth schema of Supabase Auth: the same setup as Compose, then the migrations of GoTrue.
prepare_auth() {
  local name="$1"
  docker cp "$AUTH_SETUP_FILE" "$name:/tmp/setup-database.sql"
  docker exec "$name" psql --username=postgres --quiet --set=auth_db_password="$PASSWORD" \
    --file=/tmp/setup-database.sql >/dev/null
  docker run --rm --network "$NETWORK" --env GOTRUE_DB_DRIVER=postgres \
    --env GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:${PASSWORD}@${name}:5432/postgres?sslmode=disable" \
    --env GOTRUE_JWT_SECRET="$PASSWORD" --env API_EXTERNAL_URL=http://localhost --env GOTRUE_SITE_URL=http://localhost \
    "$AUTH_IMAGE" auth migrate >/dev/null 2>&1
}

# Runs a command of the tools image connected to one of the databases, with the work folder at /work.
tools() {
  local host="$1"
  shift
  docker run --rm --network "$NETWORK" --volume "$WORK_DIR:/work" \
    --env PGHOST="$host" --env PGUSER=postgres --env PGPASSWORD="$PASSWORD" --env PGDATABASE=postgres \
    --env AGE_RECIPIENTS_FILE=/work/recipients.txt --env AGE_IDENTITY_FILE=/work/identity.key \
    "$TOOLS_IMAGE" "$@"
}

sql() {
  local name="$1" query="$2"
  docker exec "$name" psql --username=postgres --no-psqlrc --tuples-only --no-align --set=ON_ERROR_STOP=1 \
    --command="$query"
}

# One line per table of public with its exact row count, plus the policies and the migrations.
fingerprint() {
  local name="$1" table
  for table in $(sql "$name" "select tablename from pg_tables where schemaname = 'public' order by 1"); do
    echo "${table}=$(sql "$name" "select count(*) from public.\"${table}\"")"
  done
  sql "$name" "select tablename || ':' || policyname from pg_policies where schemaname = 'public' order by 1"
  sql "$name" "select version || ':' || checksum from flyway_schema_history order by installed_rank"
  sql "$name" "select relname || ':' || relforcerowsecurity from pg_class c join pg_namespace n
               on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1"
  sql "$name" "select 'auth.users=' || count(*) || ':' || coalesce(md5(string_agg(id || email || encrypted_password, ',' order by id)), '')
               from auth.users"
  sql "$name" "select 'auth.identities=' || count(*) from auth.identities"
  sql "$name" "select 'auth.mfa_factors=' || count(*) || ':' || coalesce(md5(string_agg(id || secret || status, ',' order by id)), '')
               from auth.mfa_factors"
}

docker build --quiet --tag "$TOOLS_IMAGE" "$SCRIPT_DIR" >/dev/null
docker network create "$NETWORK" >/dev/null
start_database "$SOURCE"
start_database "$TARGET"
start_database "$LEGACY"
prepare_auth "$SOURCE"
prepare_auth "$TARGET"

docker run --rm --network "$NETWORK" --volume "$(native_path "$MIGRATIONS_DIR"):/flyway/sql:ro" "$FLYWAY_IMAGE" \
  -url="jdbc:postgresql://${SOURCE}:5432/postgres" -user=postgres -password="$PASSWORD" \
  -outputType=json migrate >/dev/null

# The container superuser passes RLS, like the seed of the Java tests.
sql "$SOURCE" "
  insert into tenant (id, name) values ('019a0000-0000-7000-8000-000000000001', 'Tlapalería de prueba');
  insert into branch (tenant_id, code, name) values ('019a0000-0000-7000-8000-000000000001', 'MATRIZ', 'Matriz');" \
  >/dev/null

# An owner as Supabase Auth stores one: a bcrypt hash, an e-mail identity and a verified TOTP factor (a throwaway
# secret), linked to a user of the business.
sql "$SOURCE" "
  insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values ('019a0000-0000-7000-8000-0000000000a1', 'authenticated', 'authenticated', 'owner@pos.test',
          '\$2a\$10\$abcdefghijklmnopqrstuuJ5Qd0x1rR9bVQpQm6QbqHnU5yH7h1nS', now(), now(), now());
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values ('019a0000-0000-7000-8000-0000000000a1', '019a0000-0000-7000-8000-0000000000a1',
          '{\"sub\":\"019a0000-0000-7000-8000-0000000000a1\",\"email\":\"owner@pos.test\"}', 'email', now(), now());
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values ('019a0000-0000-7000-8000-0000000000b1', '019a0000-0000-7000-8000-0000000000a1', 'phone', 'totp',
          'verified', now(), now(), 'JBSWY3DPEHPK3PXP');
  insert into app_user (id, tenant_id, display_name, role, idp_subject, active)
  values ('019a0000-0000-7000-8000-0000000000c1', '019a0000-0000-7000-8000-000000000001', 'Dueño', 'owner',
          '019a0000-0000-7000-8000-0000000000a1', true);
  insert into auth_identity (auth_user_id, tenant_id, app_user_id)
  values ('019a0000-0000-7000-8000-0000000000a1', '019a0000-0000-7000-8000-000000000001',
          '019a0000-0000-7000-8000-0000000000c1');" >/dev/null

# Supabase grants schema public to roles of its own. The target lacks them, as a drill on a plain
# PostgreSQL does, so the restore must create them.
sql "$SOURCE" "
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant select on tables to authenticated;" >/dev/null

tools "$SOURCE" age-keygen --output=/work/identity.key 2>/dev/null
tools "$SOURCE" sh -c 'age-keygen -y /work/identity.key > /work/recipients.txt'
tools "$SOURCE" create-backup.sh /work/backup.dump.age
tools "$TARGET" restore-backup.sh /work/backup.dump.age

fingerprint "$SOURCE" >"$WORK_DIR/source.txt"
fingerprint "$TARGET" >"$WORK_DIR/target.txt"
if ! diff "$WORK_DIR/source.txt" "$WORK_DIR/target.txt"; then
  echo "The restored database differs from the source." >&2
  exit 1
fi
if ! grep -q '^tenant=1$' "$WORK_DIR/target.txt" || ! grep -q '^branch=1$' "$WORK_DIR/target.txt" \
  || ! grep -q '^auth.users=1:' "$WORK_DIR/target.txt" || ! grep -q '^auth.mfa_factors=1:' "$WORK_DIR/target.txt"; then
  echo "The seeded rows did not come back." >&2
  exit 1
fi

# RLS must still hold after the restore: pos_app sees no business until the transaction names one.
sql "$TARGET" "alter role pos_app password '${PASSWORD}'" >/dev/null
visible="$(docker exec --env PGPASSWORD="$PASSWORD" "$TARGET" psql --host=127.0.0.1 --username=pos_app \
  --dbname=postgres --no-psqlrc --tuples-only --no-align --command="select count(*) from tenant")"
if [ "$visible" != "0" ]; then
  echo "pos_app read ${visible} businesses without naming one: RLS did not survive the restore." >&2
  exit 1
fi

# The user export of the restored database: the owner with its business, role and factor, and no secrets.
# The file is readable only by the user of the container that wrote it, so it is read back from the same image.
tools "$TARGET" export-users.sh /work/users.csv >/dev/null
users_csv=$(tools "$TARGET" cat /work/users.csv)
if ! grep -q '^owner@pos.test,019a0000-0000-7000-8000-000000000001,owner,t,t,.*,1$' <<<"$users_csv" \
  || grep -q -e '\$2a\$' -e 'JBSWY3DPEHPK3PXP' <<<"$users_csv"; then
  echo "The user export is wrong or carries a secret:" >&2
  echo "$users_csv" >&2
  exit 1
fi
if [ "$(tools "$TARGET" stat -c %a /work/users.csv)" != "600" ]; then
  echo "The user export is readable by others." >&2
  exit 1
fi

# A backup of format 1 (one public dump, before AUTH-07) still restores, into a plain PostgreSQL without auth.
tools "$SOURCE" sh -c 'cd /work && age --decrypt --identity=identity.key backup.dump.age | tar --extract --to-stdout public.dump \
  | age --encrypt --recipients-file=recipients.txt --output=legacy.dump.age'
tools "$LEGACY" restore-backup.sh /work/legacy.dump.age >/dev/null
if [ "$(sql "$LEGACY" "select count(*) from tenant")" != "1" ]; then
  echo "A backup of format 1 did not restore." >&2
  exit 1
fi

echo "Round trip passed: $(grep -c '=' "$WORK_DIR/target.txt") tables with the same rows, policies, migrations, accounts and RLS."
