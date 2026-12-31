#!/usr/bin/env bash
# Railway deployment helper for Confidential Intents Guard
# Run: ./scripts/deploy_railway.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "═══════════════════════════════════════════════════════════════"
echo "  Confidential Intents Guard — Railway Deployment Helper"
echo "═══════════════════════════════════════════════════════════════"
echo ""

# Check Railway CLI
if ! command -v railway &>/dev/null; then
    echo "❌ Railway CLI not found. Install it first:"
    echo "   brew install railway    # macOS"
    echo "   npm i -g @railway/cli   # npm"
    exit 1
fi

# Check logged in
if ! railway whoami &>/dev/null; then
    echo "🔐 Please log in to Railway:"
    railway login
fi

echo ""
echo "📋 This script will:"
echo "   1. Create a new Railway project (or link existing)"
echo "   2. Deploy backend service (target: backend)"
echo "   3. Deploy frontend service (target: frontend)"
echo "   4. Show you the environment variables to set"
echo ""

read -p "Continue? (y/N) " -n 1 -r
echo
[[ $REPLY =~ ^[Yy]$ ]] || { echo "Aborted."; exit 1; }

# Generate auth token if not provided
if [[ -z "${MVP_WEB_AUTH_TOKEN:-}" ]]; then
    MVP_WEB_AUTH_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
    echo ""
    echo "🔑 Generated MVP_WEB_AUTH_TOKEN: $MVP_WEB_AUTH_TOKEN"
    echo "   (Save this — you'll need it for both services)"
fi

# Initialize project
echo ""
echo "🚀 Initializing Railway project..."
if [[ -f "railway.toml" ]]; then
    echo "   Using existing railway.toml"
else
    echo "   No railway.toml found, creating..."
fi

# Try to link existing project or create new
if railway status &>/dev/null; then
    echo "   Already linked to a project"
else
    echo "   Creating new project..."
    railway init --name "confidential-intents-guard"
fi

# Create services first (if they don't exist)
echo ""
echo "🔧 Creating BACKEND service..."
railway service create backend --dockerfile privacy-intents-mvp/Dockerfile --target backend 2>/dev/null || echo "   (service may already exist)"

echo ""
echo "🔧 Creating FRONTEND service..."
railway service create frontend --dockerfile privacy-intents-mvp/Dockerfile --target frontend 2>/dev/null || echo "   (service may already exist)"

# Deploy backend first
echo ""
echo "📦 Deploying BACKEND service (target: backend)..."
railway up --service backend --detach

echo ""
echo "⏳ Waiting for backend to be ready..."
sleep 15

# Deploy frontend
echo ""
echo "📦 Deploying FRONTEND service (target: frontend)..."
railway up --service frontend --detach

echo ""
echo "⏳ Waiting for frontend to be ready..."
sleep 15

# Show status
echo ""
echo "═══════════════════════════════════════════════════════════════"
echo "  ✅ Deployment initiated! Now configure environment variables:"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo "🔧 Go to Railway dashboard → your project → each service → Variables"
echo ""
echo "┌─────────────────────────────────────────────────────────────────┐"
echo "│ BACKEND SERVICE (click 'backend' service → Variables)          │"
echo "├─────────────────────────────────────────────────────────────────┤"
echo "│ NEAR_INTENTS_AGENT_API_KEY = your_actual_key_here              │"
echo "│ AGENT_ID = your_actual_agent_id_here                           │"
echo "│ MVP_WEB_AUTH_TOKEN = $MVP_WEB_AUTH_TOKEN"
echo "│ MVP_MODE = live                                                │"
echo "└─────────────────────────────────────────────────────────────────┘"
echo ""
echo "┌─────────────────────────────────────────────────────────────────┐"
echo "│ FRONTEND SERVICE (click 'frontend' service → Variables)        │"
echo "├─────────────────────────────────────────────────────────────────┤"
echo "│ BACKEND_URL = http://backend.railway.internal:8765             │"
echo "│ MVP_WEB_AUTH_TOKEN = $MVP_WEB_AUTH_TOKEN"
echo "│ MVP_MODE = live                                                │"
echo "│ BACKEND_TIMEOUT_MS = 70000                                     │"
echo "└─────────────────────────────────────────────────────────────────┘"
echo ""
echo "🔑 Your MVP_WEB_AUTH_TOKEN (save this!):"
echo "   $MVP_WEB_AUTH_TOKEN"
echo ""
echo "🌐 After setting variables, Railway will auto-redeploy."
echo "   Frontend URL: https://\$(railway domain --service frontend)"
echo ""
echo "📋 Verify deployment:"
echo "   curl -fsS \$(railway domain --service frontend)/ | grep 'Stop AI Wallets'"
echo "   curl -fsS \$(railway domain --service frontend)/console"
echo "   curl -fsS \$(railway domain --service frontend)/api/readyz"
echo ""
echo "🎉 To add custom domain: Railway dashboard → frontend service → Settings → Domains"