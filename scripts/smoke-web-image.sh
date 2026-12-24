#!/usr/bin/env bash
# Starts a built panel image the way Cloud Run does (ADR 0130) and checks that the sign-in page and the
# self-invoicing portal answer, then that the image stays small enough for the free tier of Artifact Registry.
# The settings are throwaway values: neither page calls Supabase or the core on GET.
# Usage: scripts/smoke-web-image.sh <image>. The container is removed on exit.

set -euo pipefail

readonly IMAGE="${1:?Usage: $0 <panel image>}"
readonly CONTAINER="pos-smoke-web-$$"
readonly PORT="${SMOKE_PORT:-18081}"
# The uncompressed size; Artifact Registry stores about a third of it. Past this, look at what the trace added.
readonly MAX_BYTES="${MAX_WEB_IMAGE_BYTES:-350000000}"

cleanup() {
  docker rm --force "$CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

size="$(docker image inspect --format '{{.Size}}' "$IMAGE")"
echo "Uncompressed image size: ${size} bytes (limit ${MAX_BYTES})."
if (( size > MAX_BYTES )); then
  echo "The panel image grew past ${MAX_BYTES} bytes." >&2
  exit 1
fi

docker run --detach --name "$CONTAINER" --publish "127.0.0.1:${PORT}:8080" \
  --env PANEL_SUPABASE_URL=https://smoke.supabase.co \
  --env PANEL_SUPABASE_PUBLISHABLE_KEY=sb_publishable_smoke \
  --env PANEL_TRUSTED_PROXY_HOPS=1 \
  --env PANEL_BASE_URL="http://127.0.0.1:${PORT}" \
  --env PANEL_CORE_API_URL=http://127.0.0.1:9 \
  --env PANEL_SESSION_SECRET="smoke-session-secret-$$-0123456789abcdef" \
  "$IMAGE" >/dev/null

if ! WEB_ATTEMPTS=6 bash "$(dirname "$0")/check-web-pages.sh" "http://127.0.0.1:${PORT}"; then
  echo "--- last lines of the panel log ---" >&2
  docker logs "$CONTAINER" 2>&1 | tail -40 >&2 || true
  exit 1
fi
echo "The panel image serves the sign-in page and the portal."
