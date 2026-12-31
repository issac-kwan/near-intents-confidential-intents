#!/usr/bin/env bash
# Railway deployment helper for Trivium.
# Run: ./scripts/deploy_railway.sh
#
# Railway builds one Dockerfile per service and does not expose Docker build
# targets in the Dashboard, so Trivium runs as two services backed by two
# Dockerfiles:
#   backend  -> Dockerfile.backend  (Python web.py, port 8765)
#   frontend -> Dockerfile.frontend (Next.js, port 3000)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "═══════════════════════════════════════════════════════════════"
echo "  Trivium — Railway Deployment Helper"
echo "═══════════════════════════════════════════════════════════════"
echo ""

if ! command -v railway &>/dev/null; then
    echo "❌ Railway CLI not found. Install it first:"
    echo "   brew install railway    # macOS"
    echo "   npm i -g @railway/cli   # npm"
    exit 1
fi

if ! railway whoami &>/dev/null; then
    echo "🔐 Log in to Railway:"
    railway login
fi

if [[ -z "${MVP_WEB_AUTH_TOKEN:-}" ]]; then
    MVP_WEB_AUTH_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
    echo "🔑 Generated MVP_WEB_AUTH_TOKEN: $MVP_WEB_AUTH_TOKEN"
    echo "   (Use the same value on both services.)"
    echo ""
fi

cat <<EOF
📋 Railway setup (Dashboard → project → + New Service → GitHub repo):

  1. Create the BACKEND service
     - Root Directory   : privacy-intents-mvp
     - Dockerfile Path  : Dockerfile.backend
     - Variables        : MVP_MODE=live
                          MVP_WEB_AUTH_TOKEN=$MVP_WEB_AUTH_TOKEN
                          NEAR_INTENTS_AGENT_API_KEY=<your key>
                          AGENT_ID=<your agent id>
     - Settings → Networking → Generate Domain (target port 8765)

  2. Create the FRONTEND service
     - Root Directory   : privacy-intents-mvp
     - Dockerfile Path  : Dockerfile.frontend
     - Variables        : BACKEND_URL=http://backend.railway.internal:8765
                          MVP_WEB_AUTH_TOKEN=$MVP_WEB_AUTH_TOKEN
                          MVP_MODE=live
                          BACKEND_TIMEOUT_MS=70000
     - Settings → Networking → Generate Domain (target port 3000)

  3. Verify from your shell:
     railway domain list --service frontend
     railway domain list --service backend
     curl -fsS <frontend-url>/ | grep "Stop AI Wallets"
     curl -fsS <frontend-url>/api/readyz
     curl -fsS <backend-url>/readyz

💡 No railway.toml is needed — service build settings live in the Railway Dashboard.
EOF
