#!/usr/bin/env bash
# Production launcher for the live read-only Confidential Intents Guard.
#
# Starts:
#   1. python3 web.py --agent-api   (read-only Agent API dry quotes, DRY_RUN_ONLY)
#   2. web-ui: npm run start        (Next.js production server, server-side proxy)
#
# Fails closed if the Agent API credentials (NEAR_INTENTS_AGENT_API_KEY + AGENT_ID)
# are missing, if the Next.js production build is missing, or if a process exits.
# MVP_WEB_AUTH_TOKEN is generated when absent (loopback only) or reused from the
# environment / .env and forwarded to both the backend and the Next.js server-side
# proxy. It is never passed on a command line or printed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"

# Load .env for shell-side variables (MVP_WEB_AUTH_TOKEN, etc.) without
# executing it as shell code and without overriding variables already exported
# by the caller (runtime environment wins over the file, matching src/config.py).
if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key="${line%%=*}"
    value="${line#*=}"
    key="${key//[[:space:]]/}"
    if [[ "$value" =~ ^\".*\"$ || "$value" =~ ^\'.*\'$ ]]; then
      value="${value:1:${#value}-2}"
    fi
    if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ && -z "${!key+x}" ]]; then
      export "$key=$value"
    fi
  done < "$ENV_FILE"
fi

HOST="${HOST:-127.0.0.1}"
WEB_HOST="${WEB_HOST:-$HOST}"
BACKEND_PORT="${BACKEND_PORT:-8765}"
WEB_UI_PORT="${WEB_UI_PORT:-3000}"
PROFILE="${MVP_DEFAULT_POLICY:-balanced_defi}"

if [[ ! -f "$ROOT/web.py" ]]; then
  echo "start_prod.sh: cannot find web.py in $ROOT" >&2
  exit 2
fi

if [[ ! -d "$ROOT/web-ui/node_modules" ]]; then
  echo "start_prod.sh: web-ui dependencies missing — run: cd \"$ROOT/web-ui\" && npm ci" >&2
  exit 2
fi

if [[ ! -f "$ROOT/web-ui/.next/BUILD_ID" ]]; then
  echo "start_prod.sh: web-ui production build missing — run: cd \"$ROOT/web-ui\" && npm run build" >&2
  exit 2
fi

# Fail closed on missing live-mode credentials before starting anything.
if [[ -z "${NEAR_INTENTS_AGENT_API_KEY:-}" || -z "${AGENT_ID:-}" ]]; then
  echo "start_prod.sh: FAILED CLOSED — live read-only mode requires NEAR_INTENTS_AGENT_API_KEY and AGENT_ID in .env (no grant token is needed)." >&2
  echo "start_prod.sh: for deterministic mock mode use: python3 web.py --mock" >&2
  exit 2
fi

if [[ -z "${MVP_WEB_AUTH_TOKEN:-}" ]]; then
  MVP_WEB_AUTH_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
fi
export MVP_WEB_AUTH_TOKEN
export BACKEND_URL="http://127.0.0.1:${BACKEND_PORT}"

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$FRONTEND_PID" ]] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill -TERM "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [[ -n "$BACKEND_PID" ]] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill -TERM "$BACKEND_PID" 2>/dev/null || true
  fi
  # Give both servers a moment for graceful shutdown, then force-stop.
  for _ in $(seq 1 40); do
    if { [[ -z "$FRONTEND_PID" ]] || ! kill -0 "$FRONTEND_PID" 2>/dev/null; } &&
       { [[ -z "$BACKEND_PID" ]] || ! kill -0 "$BACKEND_PID" 2>/dev/null; }; then
      break
    fi
    sleep 0.1
  done
  if [[ -n "$FRONTEND_PID" ]] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill -KILL "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [[ -n "$BACKEND_PID" ]] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill -KILL "$BACKEND_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  exit "$status"
}
trap cleanup EXIT INT TERM

(
  cd "$ROOT"
  exec python3 web.py \
    --agent-api \
    --host "$HOST" \
    --port "$BACKEND_PORT" \
    --policy "$PROFILE"
) &
BACKEND_PID=$!

# Wait for the local readiness check (no network call) and fail fast if the
# backend exited closed (for example missing credentials or malformed config).
READY=0
for _ in $(seq 1 80); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    wait "$BACKEND_PID" || status=$?
    echo "start_prod.sh: backend exited before becoming ready." >&2
    exit "${status:-1}"
  fi
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/readyz" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done
if [[ "$READY" -ne 1 ]]; then
  echo "start_prod.sh: FAILED CLOSED — backend /readyz did not become ready." >&2
  exit 1
fi

(
  cd "$ROOT/web-ui"
  exec npm run start -- -H "$WEB_HOST" -p "$WEB_UI_PORT"
) &
FRONTEND_PID=$!

echo "Confidential Intents Guard (LIVE READ-ONLY, DRY_RUN_ONLY execution)"
echo "  Backend : http://${HOST}:${BACKEND_PORT}"
echo "  Console : http://${WEB_HOST}:${WEB_UI_PORT}"
echo "  Auth    : enabled (token forwarded server-side to Next.js)"
echo "Press Ctrl+C to stop."

# Wait until either child exits; cleanup stops the other and propagates failure.
# (Avoid `wait -n`: macOS ships bash 3.2.)
while kill -0 "$BACKEND_PID" 2>/dev/null && kill -0 "$FRONTEND_PID" 2>/dev/null; do
  sleep 1
done
STATUS=0
if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
  wait "$BACKEND_PID" || STATUS=$?
else
  wait "$FRONTEND_PID" || STATUS=$?
fi
if [[ "$STATUS" -ne 0 ]]; then
  echo "start_prod.sh: a server exited unexpectedly (status $STATUS); shutting down." >&2
fi
exit "$STATUS"
