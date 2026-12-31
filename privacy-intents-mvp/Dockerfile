# syntax=docker/dockerfile:1
#
# Production live read-only image for Trivium (privacy firewall for AI wallets).
# Two build targets are used by docker-compose.yml:
#   - backend  : stdlib-only Python web.py --agent-api (dry quotes only)
#   - frontend : Next.js production server (server-side proxy to backend)
#
# Secrets are NEVER copied into the image: .env is runtime-mounted and the
# Dockerfile only copies application source. See .dockerignore.

# ── backend ──────────────────────────────────────────────────────────────────
FROM python:3.12-slim AS backend

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MVP_MODE=live

WORKDIR /app

RUN groupadd --system app && useradd --system --gid app --create-home app

COPY --chown=app:app src ./src
COPY --chown=app:app config ./config
COPY --chown=app:app web.py run_demo.py ./

USER app
EXPOSE 8765

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD python3 -c "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8765/readyz', timeout=2).status == 200 else 1)"

# Binding 0.0.0.0 requires MVP_WEB_AUTH_TOKEN and fail-closed Agent API creds
# (NEAR_INTENTS_AGENT_API_KEY + AGENT_ID), supplied at runtime by Compose.
CMD ["python3", "web.py", "--agent-api", "--host", "0.0.0.0", "--port", "8765"]

# ── frontend build ───────────────────────────────────────────────────────────
FROM node:20-alpine AS frontend-build

WORKDIR /app

COPY web-ui/package.json web-ui/package-lock.json ./
RUN npm ci

COPY web-ui ./
RUN npm run build

# ── frontend runtime ─────────────────────────────────────────────────────────
FROM node:20-alpine AS frontend

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

WORKDIR /app

COPY --from=frontend-build --chown=node:node /app/package.json ./package.json
COPY --from=frontend-build --chown=node:node /app/node_modules ./node_modules
COPY --from=frontend-build --chown=node:node /app/.next ./.next
COPY --from=frontend-build --chown=node:node /app/public ./public
COPY --from=frontend-build --chown=node:node /app/next.config.ts ./next.config.ts

USER node
EXPOSE 3000

# BACKEND_URL and MVP_WEB_AUTH_TOKEN are runtime-only env vars read server-side
# inside Route Handlers (lib/backend.ts); they are never baked into client JS.
CMD ["npm", "run", "start", "--", "-H", "0.0.0.0", "-p", "3000"]
