#!/usr/bin/env bash
# Creates .env from .env.example, with random passwords for the local stack.
# An existing .env keeps its values, because the Docker volumes were created with its passwords.
# It only receives the variables that the template added after it was created.

set -euo pipefail

readonly ENV_FILE=".env"
readonly TEMPLATE_FILE=".env.example"
readonly PASSWORD_BYTES=24
readonly GENERATED_PASSWORDS=(
  "POSTGRES_PASSWORD"
  "KEYCLOAK_DB_PASSWORD"
  "KEYCLOAK_ADMIN_PASSWORD"
  "SUPABASE_AUTH_DB_PASSWORD"
  "SUPABASE_AUTH_JWT_SECRET"
  "REDIS_PASSWORD"
  "GRAFANA_ADMIN_PASSWORD"
  "N8N_ENCRYPTION_KEY"
)

# Values generated in this run, so a key can depend on a secret written a few lines earlier.
declare -A GENERATED_VALUES=()

# Encodes standard input as base64url without padding, the encoding of JWKs and JWTs.
base64url() {
  base64 | tr -d '\n=' | tr '+/' '-_'
}

# Prints the value of a variable generated in this run or already in .env, or nothing.
# Arguments: $1 - variable name.
known_value() {
  if [[ -n "${GENERATED_VALUES[$1]:-}" ]]; then
    printf '%s' "${GENERATED_VALUES[$1]}"
  elif [[ -f "$ENV_FILE" ]]; then
    sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1
  fi
}

# Prints the JWKs of the local Supabase Auth: a new private ES256 key that signs the access tokens, and the
# HS256 secret that only verifies the service_role key. The key is read from the DER of OpenSSL, whose layout
# is fixed for P-256: the private scalar at byte 8, then x and y of the public point at bytes 58 and 90.
supabase_jwt_keys() {
  local secret der kid d x y
  secret=$(known_value SUPABASE_AUTH_JWT_SECRET)
  der=$(mktemp)
  openssl ecparam -name prime256v1 -genkey -noout | openssl ec -outform DER 2>/dev/null >"$der"
  if [[ "$(head -c 7 "$der" | od -An -tx1 | tr -d ' \n')" != "30770201010420" ]]; then
    rm -f "$der"
    echo "ERROR: OpenSSL returned an EC key in an unexpected format." >&2
    exit 1
  fi
  d=$(tail -c +8 "$der" | head -c 32 | base64url)
  x=$(tail -c +58 "$der" | head -c 32 | base64url)
  y=$(tail -c +90 "$der" | head -c 32 | base64url)
  rm -f "$der"
  kid=$(openssl rand -hex 8)
  printf "'[%s,%s]'" \
    "{\"kty\":\"EC\",\"crv\":\"P-256\",\"kid\":\"local-es256-$kid\",\"use\":\"sig\",\"alg\":\"ES256\",\"key_ops\":[\"sign\",\"verify\"],\"d\":\"$d\",\"x\":\"$x\",\"y\":\"$y\"}" \
    "{\"kty\":\"oct\",\"kid\":\"local-hs256\",\"alg\":\"HS256\",\"key_ops\":[\"verify\"],\"k\":\"$(printf '%s' "$secret" | base64url)\"}"
}

# Prints a service_role key for the local Supabase Auth: an HS256 JWT signed with SUPABASE_AUTH_JWT_SECRET that
# lasts ten years, like the legacy keys of a Supabase project. It lets local scripts call the admin API.
supabase_service_role_key() {
  local secret header payload now signature
  secret=$(known_value SUPABASE_AUTH_JWT_SECRET)
  now=$(date +%s)
  header=$(printf '%s' '{"alg":"HS256","typ":"JWT"}' | base64url)
  payload=$(printf '{"iss":"http://localhost:9999","role":"service_role","iat":%d,"exp":%d}' "$now" "$((now + 315360000))" | base64url)
  signature=$(printf '%s' "$header.$payload" | openssl dgst -sha256 -hmac "$secret" -binary | base64url)
  printf '%s.%s.%s' "$header" "$payload" "$signature"
}

# Prints a line of the template, with a generated value if its variable needs one.
# Arguments: $1 - line of the template.
fill_password() {
  local name value
  case "$1" in
    "SUPABASE_AUTH_JWT_KEYS=") printf 'SUPABASE_AUTH_JWT_KEYS=%s\n' "$(supabase_jwt_keys)"; return ;;
    "SUPABASE_SERVICE_ROLE_KEY=") printf 'SUPABASE_SERVICE_ROLE_KEY=%s\n' "$(supabase_service_role_key)"; return ;;
  esac
  for name in "${GENERATED_PASSWORDS[@]}"; do
    if [[ "$1" == "${name}=" ]]; then
      # Hexadecimal output is safe inside connection URLs.
      value=$(openssl rand -hex "$PASSWORD_BYTES")
      GENERATED_VALUES[$name]=$value
      printf '%s=%s\n' "$name" "$value"
      return
    fi
  done
  printf '%s\n' "$1"
}

create_env_file() {
  local line
  umask 077
  while IFS= read -r line || [[ -n "$line" ]]; do
    fill_password "$line"
  done <"$TEMPLATE_FILE" >"$ENV_FILE"
  echo "Created $ENV_FILE with random passwords for the local stack."
}

# Appends the variables that .env lacks. It only compares names, so it never prints a value.
add_missing_variables() {
  local line name added=0
  # A last line without a line break would otherwise join the first new variable.
  if [[ -n "$(tail -c 1 "$ENV_FILE")" ]]; then
    echo >>"$ENV_FILE"
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" =~ ^([A-Z0-9_]+)= ]]; then
      name=${BASH_REMATCH[1]}
      if ! grep -q "^${name}=" "$ENV_FILE"; then
        fill_password "$line" >>"$ENV_FILE"
        echo "Added $name to $ENV_FILE."
        added=$((added + 1))
      fi
    fi
  done <"$TEMPLATE_FILE"
  if ((added == 0)); then
    echo "$ENV_FILE already has every variable. Nothing changed."
  fi
}

if [[ -e "$ENV_FILE" ]]; then
  add_missing_variables
else
  create_env_file
fi
