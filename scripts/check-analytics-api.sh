#!/usr/bin/env bash
# Smoke test of the deployed analytics API (ADR 0133). The service is private and scales to zero, so it retries
# for up to three minutes while a cold start mounts the bucket and loads Python. It proves three things:
#   1. Cloud Run lets through a caller with an ID token in X-Serverless-Authorization (the panel's way): /health 200.
#   2. The service checks owners against the core: /model-health without an owner token answers 401, not the 503
#      of a missing ANALYTICS_CORE_API_URL.
#   3. Nobody else gets in: the same request without an ID token answers 403 from Cloud Run.
# Usage: ID_TOKEN=<id token whose audience is the url> scripts/check-analytics-api.sh <base url of the service>

set -euo pipefail

readonly BASE_URL="${1:?Usage: ID_TOKEN=<token> $0 <base url of the analytics API>}"
readonly ATTEMPTS="${ANALYTICS_ATTEMPTS:-18}"
: "${ID_TOKEN:?ID_TOKEN must hold an ID token for ${BASE_URL}}"

status_of() {
  local path="$1"
  shift
  curl --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 60 "$@" "${BASE_URL%/}${path}" || true
}

expect_status() {
  local attempts="$1" expected="$2" path="$3" code
  shift 3
  for attempt in $(seq 1 "$attempts"); do
    code="$(status_of "$path" "$@")"
    if [[ "$code" == "$expected" ]]; then
      echo "${path} answers ${expected} (attempt ${attempt})."
      return 0
    fi
    sleep 10
  done
  echo "${path} answered ${code}, expected ${expected}." >&2
  return 1
}

readonly SERVICE_AUTH="X-Serverless-Authorization: Bearer ${ID_TOKEN}"

expect_status "$ATTEMPTS" 200 /health --header "$SERVICE_AUTH"
# The instance is warm now, so the next answers come at once.
expect_status 3 401 /model-health --header "$SERVICE_AUTH"
expect_status 3 403 /health
