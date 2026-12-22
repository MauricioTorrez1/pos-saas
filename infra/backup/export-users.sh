#!/usr/bin/env bash
# Exports the people who can sign in, one CSV row per account of Supabase Auth with its business and role
# (AUTH-07, ADR 0125): to audit who has access, or to invite everyone again on another identity provider.
# Usage: export-users.sh <output.csv>
# Connection: the standard libpq variables, as create-backup.sh. Needs psql.
#
# Only what identifies the account and its access: e-mail, business, role, whether it is active and confirmed,
# dates, and how many verified TOTP factors it has. Never password hashes, factor secrets or tokens: those only
# travel inside the encrypted backup. The CSV still holds e-mail addresses (personal data, LFPDPPP): it is written
# readable only by you, it refuses to overwrite a file, and it must not be committed or sent by chat.

set -euo pipefail

readonly OUTPUT="${1:?Usage: $0 <output.csv>}"
if [ -e "$OUTPUT" ]; then
  echo "$OUTPUT already exists. Choose another name; nothing was written." >&2
  exit 1
fi

umask 077
psql --no-psqlrc --quiet --set=ON_ERROR_STOP=1 --output="$OUTPUT" <<'SQL'
\copy (SELECT u.email, i.tenant_id, a.role, coalesce(a.active, false) AS active, u.email_confirmed_at IS NOT NULL AS email_confirmed, u.created_at, u.last_sign_in_at, (SELECT count(*) FROM auth.mfa_factors f WHERE f.user_id = u.id AND f.factor_type = 'totp' AND f.status = 'verified') AS verified_totp_factors FROM auth.users u LEFT JOIN public.auth_identity i ON i.auth_user_id = u.id LEFT JOIN public.app_user a ON a.tenant_id = i.tenant_id AND a.id = i.app_user_id ORDER BY i.tenant_id NULLS LAST, u.email) TO STDOUT WITH (FORMAT csv, HEADER true)
SQL
echo "Exported $(($(wc -l <"$OUTPUT") - 1)) account(s) to $OUTPUT. It holds e-mail addresses: keep it private."
