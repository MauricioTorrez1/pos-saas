#!/usr/bin/env bash
# Checks the local Supabase Auth of the core profile against the production settings (AUTH-06, ADR 0125):
# its JWKS publishes only an ES256 public key, public sign-up is refused, an invitation reaches Mailpit, and
# without the access token hook of the core (V32) no token is issued. Needs the core profile running.
# Usage: bash scripts/check-local-auth.sh

set -euo pipefail

readonly AUTH_URL="http://127.0.0.1:54321/auth/v1"
readonly MAILPIT_URL="http://127.0.0.1:8025"

if [[ ! -f .env ]]; then
  echo "ERROR: .env is missing. Run: bash scripts/create-dev-env.sh" >&2
  exit 1
fi
service_role_key=$(sed -n 's/^SUPABASE_SERVICE_ROLE_KEY=//p' .env | head -n 1)
readonly service_role_key
reply=$(mktemp)
readonly reply
trap 'rm -f "$reply"' EXIT

# Prints an error and stops.
# Arguments: $1 - message.
fail() {
  echo "ERROR: $1" >&2
  exit 1
}

# Prints the HTTP status of a JSON POST and keeps the body in the file $reply.
# Arguments: $1 - path, $2 - JSON body, $3 - optional bearer token.
post_json() {
  local headers=(-H "Content-Type: application/json")
  if [[ -n "${3:-}" ]]; then
    headers+=(-H "Authorization: Bearer $3")
  fi
  curl --silent --output "$reply" --write-out '%{http_code}' -X POST "${headers[@]}" -d "$2" "$AUTH_URL$1"
}

jwks=$(curl --fail --silent --show-error "$AUTH_URL/.well-known/jwks.json")
[[ "$jwks" == *'"alg":"ES256"'* ]] || fail "the JWKS has no ES256 key: $jwks"
[[ "$jwks" != *'"kty":"oct"'* && "$jwks" != *'"d":'* ]] || fail "the JWKS publishes a secret or a private key"
echo "JWKS: one ES256 public key, no secrets."

status=$(post_json /signup '{"email":"stranger@pos.localhost","password":"Str0ng-passw0rd!"}')
[[ "$status" == "422" ]] && grep -q signup_disabled "$reply" || fail "public sign-up answered $status: $(cat "$reply")"
echo "Public sign-up: refused."

invited="invited-$RANDOM@pos.localhost"
status=$(post_json /invite "{\"email\":\"$invited\"}" "$service_role_key")
[[ "$status" == "200" ]] || fail "the invitation answered $status: $(cat "$reply")"
for _ in $(seq 1 10); do
  if curl --fail --silent "$MAILPIT_URL/api/v1/search?query=to:$invited" | grep -q '"messages_count":[1-9]'; then
    echo "Invitation: delivered to Mailpit."
    break
  fi
  sleep 1
done
curl --fail --silent "$MAILPIT_URL/api/v1/search?query=to:$invited" | grep -q '"messages_count":[1-9]' \
  || fail "the invitation did not reach Mailpit"
message_id=$(curl --fail --silent "$MAILPIT_URL/api/v1/search?query=to:$invited" | grep -o '"ID":"[^"]*"' | head -n 1 | cut -d '"' -f 4)
curl --fail --silent "$MAILPIT_URL/api/v1/message/$message_id" | grep -q 'localhost:3000/auth/confirm?token_hash=' \
  || fail "the invitation does not link to the panel's /auth/confirm (the templates of supabase-gateway)"
echo "Invitation: the production template, with a link to the panel's /auth/confirm."

user="unlinked-$RANDOM@pos.localhost"
status=$(post_json /admin/users "{\"email\":\"$user\",\"password\":\"Str0ng-passw0rd!\",\"email_confirm\":true}" "$service_role_key")
[[ "$status" == "200" ]] || fail "creating a user answered $status: $(cat "$reply")"
status=$(post_json "/token?grant_type=password" "{\"email\":\"$user\",\"password\":\"Str0ng-passw0rd!\"}")
[[ "$status" != "200" ]] || fail "an account without a link to a business got a token"
echo "Sign-in of an account without a business: refused ($status)."
