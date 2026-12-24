#!/usr/bin/env bash
# Asks a deployed panel for its sign-in page, the self-invoicing portal and the repair status page until each answers
# 200 (ADR 0130, ADR 0137). The panel scales to zero, so the first answer may wait for a cold start; three minutes cover
# it. No page needs a session or calls the core on GET, so a 200 proves the server starts with its settings (a missing
# or short session secret answers 500).
# Usage: scripts/check-web-pages.sh <base url of the panel>

set -euo pipefail

readonly BASE_URL="${1:?Usage: $0 <base url of the panel>}"
readonly ATTEMPTS="${WEB_ATTEMPTS:-18}"
readonly PAGES=("/auth/sign-in" "/factura" "/reparacion")

page_answers() {
  local url="$1" code
  code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 60 "$url" || true)"
  [[ "$code" == "200" ]]
}

for page in "${PAGES[@]}"; do
  url="${BASE_URL%/}${page}"
  for attempt in $(seq 1 "$ATTEMPTS"); do
    if page_answers "$url"; then
      echo "${page} answers 200 (attempt ${attempt})."
      continue 2
    fi
    sleep 10
  done
  echo "${url} did not answer 200." >&2
  exit 1
done
