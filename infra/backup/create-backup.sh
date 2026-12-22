#!/usr/bin/env bash
# Dumps the public schema of the database and the accounts of Supabase Auth, and encrypts them with age for
# every recipient (ADR 0083, ADR 0125).
# Usage: create-backup.sh <output file>
# Connection: the standard libpq variables (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD, PGSSLMODE).
# Needs pg_dump and pg_restore 17 or newer (Supabase runs 17) and age on PATH.
# Variables: AGE_RECIPIENTS_FILE (default: age-recipients.txt next to this script).
#
# The plain dumps only live in a private temporary directory, are checked with pg_restore --list before they are
# encrypted, and are deleted on exit whatever happens.
#
# Format 2 (AUTH-07): the encrypted file is a tar with public.dump and, when the database has Supabase Auth,
# auth.dump: the data only of auth.users, auth.identities and auth.mfa_factors (accounts, password hashes and TOTP
# secrets). Supabase Free keeps no backup the owner can download, so without it a lost project means inviting
# everyone again and enrolling every factor again. Sessions and refresh tokens are left out: people sign in again.
# restore-backup.sh still reads format 1, a single public dump.

set -euo pipefail

readonly OUTPUT="${1:?Usage: $0 <output file>}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
readonly SCRIPT_DIR
readonly RECIPIENTS="${AGE_RECIPIENTS_FILE:-$SCRIPT_DIR/age-recipients.txt}"

if ! grep -q '^age1' "$RECIPIENTS"; then
  echo "No age1 public key in $RECIPIENTS: nothing could decrypt the backup." >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
readonly WORK_DIR
chmod 700 "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT
readonly PLAIN="$WORK_DIR/public.dump"
readonly AUTH_PLAIN="$WORK_DIR/auth.dump"
readonly BUNDLE="$WORK_DIR/backup.tar"
readonly AUTH_TABLES=("auth.users" "auth.identities" "auth.mfa_factors")

# Custom format: compressed, and pg_restore can pick objects from it. Only the public schema: the other
# schemas of a Supabase project (auth, storage, ...) belong to Supabase. Ownership is left out because the
# restore runs as whichever role owns the target database; grants to pos_app and the RLS policies stay in.
pg_dump --format=custom --compress=9 --schema=public --no-owner --file="$PLAIN"

# A dump that pg_restore cannot list is not a backup.
table_count="$(pg_restore --list "$PLAIN" | grep -c ' TABLE public ' || true)"
if [ "$table_count" -eq 0 ]; then
  echo "The dump has no tables of the public schema." >&2
  exit 1
fi

# The schema of auth belongs to Supabase, which recreates it in any new project, so only its rows travel.
# pg_dump orders the tables by their foreign keys, so users come before identities and factors.
bundle_files=("public.dump")
auth_users_table="$(psql --no-psqlrc --tuples-only --no-align --command "select to_regclass('auth.users') is not null")"
if [ "$auth_users_table" = "t" ]; then
  table_args=()
  for table in "${AUTH_TABLES[@]}"; do
    table_args+=("--table=$table")
  done
  pg_dump --format=custom --compress=9 --data-only --no-owner "${table_args[@]}" --file="$AUTH_PLAIN"
  auth_count="$(pg_restore --list "$AUTH_PLAIN" | grep -c ' TABLE DATA auth ' || true)"
  if [ "$auth_count" -ne "${#AUTH_TABLES[@]}" ]; then
    echo "The dump of Supabase Auth has ${auth_count} of ${#AUTH_TABLES[@]} tables." >&2
    exit 1
  fi
  bundle_files+=("auth.dump")
else
  echo "No Supabase Auth in this database (auth.users is missing): only the public schema is saved." >&2
fi

tar --create --file="$BUNDLE" --directory="$WORK_DIR" "${bundle_files[@]}"
age --encrypt --recipients-file="$RECIPIENTS" --output="$OUTPUT" "$BUNDLE"
echo "Encrypted backup with ${table_count} tables of public and ${#bundle_files[@]} dump(s): $(wc -c <"$OUTPUT") bytes in ${OUTPUT}."
