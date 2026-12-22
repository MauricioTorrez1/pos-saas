#!/usr/bin/env bash
# Removes the TOTP factors of one account of Supabase Auth, so a person who lost their phone can sign in with
# their password and enroll a new factor (AUTH-07, ADR 0125). Follow docs/recuperar-segundo-factor.md first: the
# identity of the person is confirmed in person, never by e-mail or chat alone.
# It lists the factors, asks before deleting, and never prints or stores the secret key.
# Usage:
#   local:      bash scripts/remove-totp-factor.sh <email>
#   production: SUPABASE_AUTH_URL=https://<project ref>.supabase.co/auth/v1 bash scripts/remove-totp-factor.sh <email>
# Locally the key is SUPABASE_SERVICE_ROLE_KEY of .env; in production it is asked without echo (the secret key
# of the project, Settings > API Keys in the Supabase dashboard).

set -euo pipefail

readonly AUTH_URL="${SUPABASE_AUTH_URL:-http://127.0.0.1:54321/auth/v1}"
email=${1:-}
readonly email
if [[ ! "$email" =~ ^[^\"\'[:space:]]+@[^\"\'[:space:]]+$ ]]; then
  echo "Usage: bash scripts/remove-totp-factor.sh <email>" >&2
  exit 2
fi

if [[ "$AUTH_URL" == http://127.0.0.1:* || "$AUTH_URL" == http://localhost:* ]]; then
  key=$(sed -n 's/^SUPABASE_SERVICE_ROLE_KEY=//p' .env 2>/dev/null | head -n 1)
else
  read -r -s -p "Secret key of the project (not echoed): " key
  echo
fi
if [[ -z "$key" ]]; then
  echo "ERROR: no admin key." >&2
  exit 1
fi

# Calls the admin API and prints the body; stops on an unexpected status.
# Arguments: $1 - method, $2 - path, $3 - expected status.
admin_api() {
  local reply status headers=(-H "apikey: $key")
  # A JWT key (the service_role key) also goes as the bearer; a new secret key (sb_secret_...) only as apikey,
  # because the gateway of Supabase turns it into a short-lived token itself.
  if [[ "$key" != sb_* ]]; then
    headers+=(-H "Authorization: Bearer $key")
  fi
  reply=$(curl --silent --write-out '\n%{http_code}' -X "$1" "$AUTH_URL$2" "${headers[@]}")
  status=${reply##*$'\n'}
  if [[ "$status" != "$3" ]]; then
    echo "ERROR: $1 $2 answered $status: ${reply%$'\n'*}" >&2
    exit 1
  fi
  printf '%s' "${reply%$'\n'*}"
}

# The admin list filters by a substring of the e-mail; the exact address is then picked from the result. Each
# user object starts with its id and has its e-mail before any nested object, so splitting at { keeps them together.
users=$(admin_api GET "/admin/users?per_page=50&filter=$(printf '%s' "$email" | sed 's/@/%40/; s/+/%2B/g')" 200)
user_id=$(printf '%s' "$users" | tr '{' '\n' | grep -F "\"email\":\"$email\"" | sed -nE 's/.*"id":"([0-9a-f-]{36})".*/\1/p' | head -n 1)
if [[ -z "$user_id" ]]; then
  echo "ERROR: there is no account with the e-mail $email." >&2
  exit 1
fi

factors=$(admin_api GET "/admin/users/$user_id/factors" 200)
mapfile -t factor_ids < <(printf '%s' "$factors" | grep -oE '"id":"[0-9a-f-]{36}"' | cut -d'"' -f4)
if ((${#factor_ids[@]} == 0)); then
  echo "The account $email has no factors. Nothing to remove."
  exit 0
fi
echo "The account $email ($user_id) has ${#factor_ids[@]} factor(s):"
printf '%s' "$factors" | grep -oE '"friendly_name":"[^"]*"|"status":"[^"]*"|"created_at":"[^"]*"' | paste - - - | sed 's/^/  /'

read -r -p "Remove all of them? Type the e-mail to confirm: " confirmation
if [[ "$confirmation" != "$email" ]]; then
  echo "Cancelled. Nothing changed."
  exit 1
fi
for factor_id in "${factor_ids[@]}"; do
  admin_api DELETE "/admin/users/$user_id/factors/$factor_id" 200 >/dev/null
  echo "Removed factor $factor_id."
done
unset key
echo "Done. Supabase records the removal in its audit log. The person signs in with their password and enrolls a new factor."
