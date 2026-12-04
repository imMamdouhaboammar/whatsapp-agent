#!/usr/bin/env bash
# Local synthetic pilot only. No production runtime, WhatsApp or live model.
set -euo pipefail
cd "$(dirname "$0")/.."
BUN_BIN="${BUN_BIN:-$HOME/.local/bin/bun}"
if [[ ! -x "$BUN_BIN" ]]; then BUN_BIN="$(command -v bun)"; fi
if [[ -z "${COORDINATOR_DRAFT_PILOT_TOKEN:-}" ]]; then
  read -r -s -p 'Local pilot access token (choose one for this run): ' COORDINATOR_DRAFT_PILOT_TOKEN
  printf '\n'
fi
if [[ -z "$COORDINATOR_DRAFT_PILOT_TOKEN" ]]; then
  echo 'The local pilot requires a token.' >&2
  exit 1
fi
export COORDINATOR_DRAFT_PILOT_TOKEN
export COORDINATOR_DRAFT_PILOT_PORT="${COORDINATOR_DRAFT_PILOT_PORT:-4319}"
export COORDINATOR_PILOT_UI_PORT="${COORDINATOR_PILOT_UI_PORT:-43280}"
backend=''
frontend=''
cleanup() {
  if [[ -n "$frontend" ]]; then kill "$frontend" 2>/dev/null || true; fi
  if [[ -n "$backend" ]]; then kill "$backend" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"$BUN_BIN" run scripts/coordinator-draft-pilot-server.ts &
backend=$!
(
  unset COORDINATOR_DRAFT_PILOT_TOKEN
  cd ui
  exec "$BUN_BIN" run ./node_modules/vite/bin/vite.js --config vite.coordinator-draft-pilot.config.ts
) &
frontend=$!
printf 'Open http://127.0.0.1:%s/coordinator-draft-pilot.html when Vite is ready.\n' "$COORDINATOR_PILOT_UI_PORT"
wait "$frontend"
