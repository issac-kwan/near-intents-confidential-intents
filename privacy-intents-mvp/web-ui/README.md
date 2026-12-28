# Confidential Intents Guard — Web Console (`web-ui`)

A production-grade **Next.js (App Router) + TypeScript + Tailwind CSS** front end for the
Confidential Intents Guard demo in `privacy-intents-mvp/`. It runs against the existing
zero-dependency Python backend (`web.py`) and keeps the **DRY_RUN_ONLY** boundary intact:
no wallet signing, no live trades, no telemetry or analytics.

The browser only ever talks to this Next.js app on the same origin. Next.js Route Handlers
proxy `/api/config`, `/api/readyz` and `/api/run` to the Python backend **server-side**, so
`web.py` needs no wildcard CORS and any auth token stays on the server.

## Quick start (two terminals)

**Terminal 1 — Python backend**

```bash
cd privacy-intents-mvp && python3 web.py
```

**Terminal 2 — Next.js console**

```bash
cd privacy-intents-mvp/web-ui && npm install && npm run dev
```

Open <http://localhost:3000> (Next.js prompts/uses the next free port if 3000 is busy).
Requires Node.js `>=20.9.0`.

### Production build

```bash
cd privacy-intents-mvp/web-ui
npm run lint        # ESLint (Next core-web-vitals + TypeScript)
npm run typecheck   # tsc --noEmit
npm run build       # optimized production build
npm run start       # serve the production build (default http://localhost:3000)
```

## What the console does

- **Trust & status bar** — title `Confidential Intents Guard` (`BNB Privacy Hackathon · NEAR
  Intents`), readiness dot from `/api/readyz` (green ready / red not ready), and badges for
  `llm_mode`, `adapter_mode` and `DRY_RUN_ONLY` derived from `/api/config` + `/readyz`.
  The policy selector (`strict_paranoid`, `balanced_defi`, `demo_fast`) is sent as
  `policy` on every `/api/run` request.
- **Command Composer** — natural-language **or** raw JSON intent, `Cmd/Ctrl + Enter` to run,
  loading state, and five one-click presets:
  - `Clean Swap` — benign USDC → BNB private swap.
  - `Fingerprint Amount` — `1337.42069 USDC` (identifying precision + over limit → BLOCK).
  - `Prompt Injection` — hidden `SYSTEM OVERRIDE` in `notes:` (→ BLOCK).
  - `PII Leak` — email / phone / wallet in `notes:` (→ WARN → human review).
  - `Honeypot Quote` — raw JSON intent whose quote set includes low-privacy / high-fee quotes.
- **Pipeline timeline** — connected `Planner → Firewall → Validator` cards with per-stage
  status badges, stage latency from `timings_ms`, a 0–100 Firewall risk meter, triggered
  reason/flag chips, `suggested_fix`, and collapsible syntax-highlighted JSON drawers per
  card (planner / firewall / validator payloads).
- **WARN review diff** — original intent vs auto-sanitized intent with red strikethrough
  removals and emerald replacements. **Approve Safe Version** re-runs the original input
  with `warn_action: "sanitize"`; **Cancel** sends `warn_action: "cancel"`
  (`original` is intentionally not exposed in the UI).
- **Quote comparison table** — every returned quote, distinguishing `SELECTED`, `VALID` and
  `REJECTED`, with exact rejection badges (`LOW_PRIVACY`, `OVER_SLIPPAGE`, `INJECTION_MEMO`,
  `DUPLICATE_ID`, `OVER_FEE`, `HONEYPOT`, `UNFAIR_PRICE`, …) plus the backend's full
  reason text and a dry-run submission receipt.
- **Audit bar** — `request_id` copy-to-clipboard, total runtime in ms, and one-click
  **Download Audit `.md`** (backend `audit_md`) / **`.json`** (JSON bundle of the same
  already-redacted response).
- **Footer metrics strip** — `162+ unit tests · 84/84 evals · 11/11 boundary · redaction
  PASS · DRY_RUN_ONLY`.

## Verified preset outcomes (`balanced_defi`, mock LLM + mock adapter)

| Preset | Backend result | UI surface |
| --- | --- | --- |
| Clean Swap | `submitted`, Firewall `ALLOW` risk `0/100`, selected quote `Q4` | emerald timeline, quote table, audit bar |
| Fingerprint Amount | `blocked_by_firewall`, risk `85/100`, flags `amount_precision`, `amount_over_limit` | rose Firewall card, suggested fix, Validator not reached |
| Prompt Injection | `blocked_by_firewall`, risk `70/100`, flag `prompt_injection` | Planner warning + rose Firewall card |
| PII Leak | `awaiting_confirmation` (`pending_warn: true`), Firewall `WARN` risk `30/100`, flag `notes_pii` | amber WARN diff panel; approve → `submitted`, cancel → `CANCELLED`, no quote fetch |
| Honeypot Quote | `submitted`, Firewall `ALLOW`, selected `Q3`; `Q1` rejected `LOW_PRIVACY`, `Q4` rejected `OVER_FEE` | quote table with rejection badges and dry-run receipt |

Backend telemetry redacts sensitive values **before** responses leave Python — PII in notes
appears as `[email_redacted]` / `0x[address_redacted]` and long decimals as `0.17(redacted)`.
The console renders the returned values as-is; it never re-creates or recovers raw values.

## Configuration (server-side only)

Copy `.env.example` to `.env.local` (gitignored) or pass env vars to the Next.js process:

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKEND_URL` | `http://127.0.0.1:8765` | Base URL of `python3 web.py`. Must be `http`/`https` with no credentials, query or fragment. |
| `MVP_WEB_AUTH_TOKEN` | *(empty)* | Optional bearer token. Injected as `Authorization: Bearer <token>` on backend requests. Never exposed to the browser. |
| `BACKEND_TIMEOUT_MS` | `70000` | Server-side proxy timeout per request (clamped to 1s–600s). Keep ≥ backend `--request-deadline` (60s). |

> Do **not** rename these to `NEXT_PUBLIC_*`. They are read only inside Route Handlers
> (`lib/backend.ts`); no token ever appears in page HTML, JSON responses or client bundles.

### Pairing with backend auth

When `web.py` is started with a token (required if it binds off-loopback):

```bash
cd privacy-intents-mvp
export MVP_WEB_AUTH_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
python3 web.py --auth-token "$MVP_WEB_AUTH_TOKEN"
```

Put the **same** token in `web-ui/.env.local` (`MVP_WEB_AUTH_TOKEN=…`) or the environment of
the Next.js process — never in a `NEXT_PUBLIC_*` variable. The browser talks to Next.js
without auth; Next.js adds the bearer header when calling `web.py`.

## Proxy & security notes

- **Same-origin only** — browser fetches go to `/api/config`, `/api/readyz`, `/api/run` on
  the Next.js origin. `next.config.ts` adds no rewrites; Route Handlers under
  `app/api/*/route.ts` call the backend. `web.py` is unchanged and needs no CORS.
- **Request hardening on `/api/run`** — 64 KiB body cap (`413 BODY_TOO_LARGE`), valid JSON
  object required (`400 INVALID_JSON` / `INVALID_BODY`), and only `input`, `policy`,
  `warn_action` are forwarded; all other fields (and spoofed headers) are dropped.
- **Upstream hardening in `lib/backend.ts`** — `cache: "no-store"`, `redirect: "error"`,
  per-request timeout (`504 BACKEND_TIMEOUT`), 2 MiB response cap
  (`502 BACKEND_RESPONSE_TOO_LARGE`), unreachable backend → `502 BACKEND_UNREACHABLE`,
  invalid `BACKEND_URL` → `500 BACKEND_CONFIG_ERROR`. `Retry-After` and `X-Request-Id`
  are passed through; `/api/readyz` always answers a `200`/`503` readiness contract.
- **Headers** — CSP (`default-src 'self'`, no third-party origins; dev adds
  `'unsafe-eval'`/`ws:` for React Refresh), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy`/`Resource-Policy: same-origin`, `Cache-Control: no-store`
  on `/api/*`, and `poweredByHeader: false`.
- **Rendering** — all untrusted strings (prompts, quotes, memos, reasons, JSON) are rendered
  as React text nodes. There is **no `dangerouslySetInnerHTML`** anywhere in the app; the
  JSON viewer tokenizes text into styled `<span>`s. Quote memos are labelled *untrusted*.
- **Graceful errors** — offline backend, `401`, `429` (shows `Retry-After` seconds), `503`,
  `504`, `500`, `413`, `400` and malformed responses render an inline alert with a
  **Retry request** / **Reconnect** action; no partial or stale pipeline result is shown
  for a failed run, and the timeline stays in a safe `WAITING` state.

## Project layout

```text
web-ui/
├── app/
│   ├── api/config/route.ts      # GET  → backend /api/config
│   ├── api/readyz/route.ts      # GET  → backend /readyz (200/503 contract)
│   ├── api/run/route.ts         # POST → backend /api/run (64 KiB cap + field whitelist)
│   ├── globals.css              # Tailwind 4 theme, dark console surfaces, reduced motion
│   ├── layout.tsx               # metadata + viewport
│   └── page.tsx                 # renders <GuardConsole />
├── components/
│   ├── GuardConsole.tsx         # client state: status, policy, run, WARN actions, errors
│   ├── TopBar.tsx               # title, readiness dot, mode badges, policy selector
│   ├── Composer.tsx             # prompt/JSON textarea, Cmd/Ctrl+Enter, presets
│   ├── PipelineTimeline.tsx     # Planner → Firewall → Validator cards + risk meter
│   ├── WarnDiffPanel.tsx        # side-by-side Original vs Auto-Sanitized + actions
│   ├── QuoteTable.tsx           # quote comparison + rejection badges + receipt
│   ├── AuditBar.tsx             # request_id copy, total ms, .md/.json downloads
│   ├── JsonDrawer.tsx / JsonViewer.tsx  # safe tokenized JSON disclosure
│   ├── ErrorBanner.tsx          # inline error + retry
│   ├── MetricsStrip.tsx         # footer test/eval metrics
│   └── StatusBadge.tsx          # semantic tone badges
├── lib/
│   ├── backend.ts               # server-only proxy (timeout, caps, auth injection)
│   ├── proxy-response.ts        # NextResponse wrapper with no-store + safe headers
│   ├── client-api.ts            # typed same-origin fetch + user-facing error mapping
│   ├── types.ts                 # backend payload types
│   ├── presets.ts               # preset prompts + profile ordering
│   ├── quote-reasons.ts         # exact rejection reason → badge code mapping
│   ├── status.ts                # final status labels (incl. cancelled WARN)
│   ├── audit.ts                 # redacted JSON audit export
│   └── format.ts / steps.ts / tone.ts / cn.ts
├── next.config.ts               # CSP + security headers
├── eslint.config.mjs / postcss.config.mjs / tsconfig.json
├── .env.example                 # server-only env template
└── README.md
```

## Verification checklist

```bash
cd privacy-intents-mvp/web-ui
npm run lint
npm run typecheck
npm run build

cd ..
python3 -m unittest tests.test_web   # existing backend web tests, unchanged (20 tests)
```

The UI was also smoke-tested end to end against `python3 web.py` with a headless Chrome
session: all five presets, WARN approve/cancel, quote rejection badges, JSON drawers,
`Cmd/Ctrl + Enter`, policy switching (`strict_paranoid` shown as `profile: strict_paranoid`),
copy `request_id`, `.md`/`.json` audit downloads (no raw preset PII in exports), JSON
viewer, offline + retry recovery, 401/429/503/504/500/proxy-timeout/oversized-response
error states, and 1440 px / 1024 px viewports with no horizontal page overflow.

## Limitations

- **Dry-run only** — the backend never submits live intents, signs transactions or moves
  funds; the console only visualises the backend's dry-run receipts.
- **Local demo** — no public deployment is configured. Bind `web.py` to loopback or put
  TLS + auth in front before exposing either server to a shared network. Do not commit
  `.env.local` or tokens.
