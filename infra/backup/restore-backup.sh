#!/usr/bin/env bash
# Decrypts a backup made by create-backup.sh and restores it into an EMPTY database (ADR 0083, ADR 0125).
# Usage: restore-backup.sh <encrypted file>
# Target: the standard libpq variables (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD, PGSSLMODE).
# Variables: AGE_IDENTITY_FILE, the private key of age (never committed; the owner keeps it offline).
# Needs pg_restore and psql 17 or newer and age on PATH.
#
# Restore drill (docs/despliegue-en-la-nube.md): run it against a throwaway local PostgreSQL 17, never
# against production. Flyway's history comes back with the data, so later migrations continue from it.
#
# Accounts of Supabase Auth (format 2): they are restored only into a target whose auth schema Supabase Auth has
# already created (a new Supabase project, or the drill after "auth migrate") and whose auth.users is empty. A
# target without it stops the restore, unless SKIP_AUTH_RESTORE=1 restores only public.

set -euo pipefail

readonly ENCRYPTED="${1:?Usage: $0 <encrypted file>}"
readonly IDENTITY="${AGE_IDENTITY_FILE:?Set AGE_IDENTITY_FILE to the private key of the backups}"

existing_tables="$(psql --no-psqlrc --tuples-only --no-align --command \
  "select count(*) from pg_tables where schemaname = 'public'")"
if [ "$existing_tables" -ne 0 ]; then
  echo "The target already has ${existing_tables} tables in public. Restore only into an empty database." >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
chmod 700 "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT
readonly DECRYPTED="$WORK_DIR/backup.bin"
PLAIN="$WORK_DIR/public.dump"
readonly AUTH_PLAIN="$WORK_DIR/auth.dump"

age --decrypt --identity="$IDENTITY" --output="$DECRYPTED" "$ENCRYPTED"

# Format 1 is one custom dump; format 2 is a tar of dumps.
if pg_restore --list "$DECRYPTED" >/dev/null 2>&1; then
  PLAIN="$DECRYPTED"
else
  tar --extract --file="$DECRYPTED" --directory="$WORK_DIR"
  [ -f "$PLAIN" ] || { echo "The backup has no public.dump." >&2; exit 1; }
fi
readonly PLAIN

restore_auth=0
if [ -f "$AUTH_PLAIN" ]; then
  auth_users_table="$(psql --no-psqlrc --tuples-only --no-align --command "select to_regclass('auth.users') is not null")"
  if [ "$auth_users_table" != "t" ]; then
    if [ "${SKIP_AUTH_RESTORE:-0}" != "1" ]; then
      echo "The backup has the accounts of Supabase Auth, but the target has no auth.users. Restore into a Supabase" >&2
      echo "project, or run 'auth migrate' of supabase/auth first, or set SKIP_AUTH_RESTORE=1 to restore only public." >&2
      exit 1
    fi
    echo "SKIP_AUTH_RESTORE=1: the accounts of Supabase Auth are not restored." >&2
  else
    existing_users="$(psql --no-psqlrc --tuples-only --no-align --command "select count(*) from auth.users")"
    if [ "$existing_users" -ne 0 ]; then
      echo "The target already has ${existing_users} accounts in auth.users. Restore only into an empty one." >&2
      exit 1
    fi
    restore_auth=1
  fi
fi

# The grants of the dump name pos_app, the role of the core (ADR 0035). Without a password it cannot log in
# until someone sets one, which is what a drill wants.
psql --no-psqlrc --quiet --set=ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_app') THEN
        CREATE ROLE pos_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END
$$;
SQL

# Supabase grants schema public to its own roles (anon, authenticated, service_role), which a plain
# PostgreSQL lacks, and pg_restore stops at the first grant to a missing role. Every other role the
# grants name is created without login, so the restore needs no knowledge of the platform.
create_granted_roles() {
  local role
  pg_restore --no-owner --file=- "$PLAIN" \
    | grep -E '^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) ' \
    | grep -oE '( TO | FROM | FOR ROLE )"?[A-Za-z_][A-Za-z0-9_$]*"?' \
    | awk '{print $NF}' | tr -d '"' | sort -u \
    | while read -r role; do
        case "$role" in PUBLIC | postgres | pos_app) continue ;; esac
        psql --no-psqlrc --quiet --set=ON_ERROR_STOP=1 --set=role="$role" <<'SQL'
SELECT format('CREATE ROLE %I NOLOGIN', :'role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
SQL
      done
}
create_granted_roles

# A dump of one schema carries its CREATE SCHEMA, but every PostgreSQL database already has public.
pg_restore --list "$PLAIN" | grep -v ' SCHEMA - public ' >"$WORK_DIR/restore.list"

# One transaction: a restore that fails halfway leaves the target as empty as it was.
pg_restore --dbname="${PGDATABASE:-postgres}" --no-owner --exit-on-error --single-transaction \
  --use-list="$WORK_DIR/restore.list" "$PLAIN"

if [ "$restore_auth" -eq 1 ]; then
  pg_restore --dbname="${PGDATABASE:-postgres}" --data-only --no-owner --exit-on-error --single-transaction "$AUTH_PLAIN"
  psql --no-psqlrc --tuples-only --no-align --command "
    select 'accounts: ' || (select count(*) from auth.users)
        || ', identities: ' || (select count(*) from auth.identities)
        || ', factors: ' || (select count(*) from auth.mfa_factors)"
fi

psql --no-psqlrc --tuples-only --no-align --command "
  select 'tables: ' || (select count(*) from pg_tables where schemaname = 'public')
      || ', policies: ' || (select count(*) from pg_policies where schemaname = 'public')
      || ', migrations: ' || (select count(*) from public.flyway_schema_history where success)"
