# Trivium — Web Console (`web-ui`)

A production-grade **Next.js (App Router) + TypeScript + Tailwind CSS** front end for
**Trivium** in `privacy-intents-mvp/`. It runs against the existing
zero-dependency Python backend (`web.py`) and keeps the **DRY_RUN_ONLY** default intact:
no wallet signing, no browser keys, no telemetry or analytics. Live swaps exist only behind
the separate, explicitly opt-in, capped `LiveExecutor` demo (off by default, fail-closed).

The app is packaged as an **AI Wallet Sidecar**: a dark landing page at `/` (before/after
demo, builder drop-in snippets, Chrome extension install guide and proof bar) funnels into
the Trivium Console at `/console`, and ships a downloadable Manifest V3 Chrome extension at
`/downloads/trivium-ext.zip` (`extension/` at the repo root).

The browser only ever talks to this Next.js app on the same origin. Next.js Route Handlers
proxy `/api/config`, `/api/readyz`, `/api/run`, `/api/status`, `/api/audit/[ref]` and
`/api/live/{quote,execute,status}` to the Python backend **server-side**, so `web.py`
needs no wildcard CORS and the auth token, API key and grant token stay on the server.
It supports the deterministic `MOCK` default and production **live read-only** mode
(`adapter_mode: "agent_api_dry_run"`, `/api/run` execution always `DRY_RUN_ONLY`). The
landing page's `#live` panel shows a `DRY_RUN_ONLY` badge unless the backend operator
explicitly enabled the capped `LiveExecutor` demo, in which case it shows `LIVE` with
remaining daily budget and hourly actions.

## Quick start (two terminals)

**Terminal 1 — Python backend**

```bash
cd privacy-intents-mvp && python3 web.py
```

**Terminal 2 — Next.js console**

```bash
cd privacy-intents-mvp/web-ui && npm install && npm run dev
```

Open <http://localhost:3000> for the landing page and <http://localhost:3000/console> for
the Trivium Console (Next.js prompts/uses the next free port if 3000 is busy).
Requires Node.js `>=20.9.0`.

### Production build

```bash
cd privacy-intents-mvp/web-ui
npm run lint        # ESLint (Next core-web-vitals + TypeScript)
npm run typecheck   # tsc --noEmit
npm run build       # optimized production build
npm run start       # serve the production build (default http://localhost:3000)
```

### Live read-only production launcher

Mock remains the deterministic default for CI/evals/unit tests (`python3 web.py --mock`).
For production live read-only dry quotes, export `NEAR_INTENTS_AGENT_API_KEY` and `AGENT_ID`
in `privacy-intents-mvp/.env`, build `web-ui`, then run the parent launcher:

```bash
cd privacy-intents-mvp
./scripts/start_prod.sh
```

It starts `python3 web.py --agent-api` + `npm run start`, generates/reuses
`MVP_WEB_AUTH_TOKEN`, forwards `BACKEND_URL` and `MVP_WEB_AUTH_TOKEN` to the Next.js
server-side proxy only, waits for `/readyz`, and shuts both processes down gracefully.
`docker compose up --build` does the same behind a Caddy reverse proxy with `.env`
mounted at runtime and never baked into an image.

Live read-only mode **fails closed**: if the Agent API credentials are missing,
`web.py --agent-api` exits at startup (and `/readyz` returns HTTP `503` if an adapter is not
ready), never silently falling back to mock. The console then shows a prominent
emerald/cyan `LIVE READ-ONLY` badge (instead of `MOCK`) and a red `FAIL-CLOSED` banner
explaining the missing credentials or unreachable backend. Execution stays
`DRY_RUN_ONLY`; no live swap, wallet signature or grant token is ever requested.

## Landing page (`/`)

- **Hero** — “The Privacy Firewall for AI Wallets on BNB Chain & NEAR Intents” with
  **Launch Live Console** → `/console` and **Download Chrome Extension (.zip)** →
  `/downloads/trivium-ext.zip`, plus a live pipeline preview.
- **Interactive Before vs. After demo** — toggle/side-by-side raw prompt
  `1337.42069 USDC (Base) to BNB (BSC) — notes: urgent payroll for alice@dao.org` vs. the
  Guard-sanitized outbound shape `1300 USDC (Base) → BNB (BSC)`, notes stripped, PII
  redacted and `confidential: true`. It is illustrative only; risky prompts still WARN or
  BLOCK and nothing is executed.
- **Builder drop-in integration strip** — copyable `cURL` / `TypeScript` / `Python` tabs
  showing `POST http://127.0.0.1:8765/api/run` with `{ input, policy }` as a sidecar.
- **Extension install guide** — download & unzip, `chrome://extensions` → Developer mode →
  Load unpacked, then start `python3 web.py` and run the quick tests.
- **Verified proof bar** — `101/101` evals · `14/14` boundary · `243` tests · redaction
  `PASS` · `DRY_RUN_ONLY`.

## Chrome extension (Manifest V3)

Source lives in [`../extension/`](../extension/) (`manifest.json`, `popup.html`, `popup.css`,
`popup.js`, icons). It is a local sidecar for `web.py` and never signs or submits swaps:

- Quick buttons **BNB Fingerprint** and **Prompt Injection**, plus policy selector
  `strict_paranoid` / `balanced_defi` / `demo_fast`.
- Calls `POST /api/run`, renders `ALLOW` emerald / `WARN` amber / `BLOCK` rose, a sanitized
  diff summary, and **Copy Safe Prompt** (notes are never copied).
- Backend status pill backed by `/readyz`, with a graceful offline/error card and retry.
- Settings toggle for the server URL (default `http://127.0.0.1:8765`) and optional bearer
  token. Permissions are minimal: `storage` + loopback host access; a custom origin requests
  Chrome host permission for that origin only. The token is stored in `chrome.storage.local`
  and is never bundled.

### Install unpacked

1. Download and unzip `trivium-ext.zip` (from the landing page, or run
   `bash privacy-intents-mvp/scripts/pack_extension.sh` to rebuild it) so `manifest.json`
   is at the folder root.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and pick
   the unzipped folder.
3. Start the backend (`cd privacy-intents-mvp && python3 web.py`), open the popup, confirm
   the backend status is online, then click **BNB Fingerprint** or **Prompt Injection**.

Repack the downloadable archive after editing `extension/`:

```bash
cd privacy-intents-mvp
bash scripts/pack_extension.sh
# → web-ui/public/downloads/trivium-ext.zip
```

## What the console does

A dense, dark-mode **DeFi security console** on an obsidian/slate backdrop: crisp 1px borders,
subtle cyan/violet ambient glow, a faint tactical grid, and `tabular-nums` monospace figures
throughout. Semantic colour is consistent everywhere: `ALLOW` emerald · `WARN` amber ·
`BLOCK` rose · `DRY_RUN_ONLY` cyan/violet.

- **Sticky command bar** — `Trivium` (`BNB Privacy Hackathon · NEAR
  Intents`), a **BNB Chain / BSC** badge showing verified-preflight asset count, a
  prominent `LIVE READ-ONLY` (emerald/cyan, when `adapter_mode === "agent_api_dry_run"`)
  or `MOCK` mode badge derived strictly from `adapter_mode` (never from `llm_mode`, so
  live read-only routing stays clear), a separate subtle `LLM: MOCK` / `LLM: LIVE` pill
  (never implying live execution), a live `/readyz` pill (polled every 20s; click to
  re-check), the policy switcher (`strict_paranoid` / `balanced_defi` / `demo_fast`,
  sent as `policy` on every `/api/run`), and a one-click `request_id` copy control. When `/readyz` returns `503`, a red `FAIL-CLOSED` banner under the bar
  states the exact reason (missing Agent API credentials or unreachable backend).
- **Scenario Lab composer** — five preset cards with chain/pair pills, expected outcome badge
  and mechanic caption, plus a natural-language / raw JSON toggle (`Cmd/Ctrl + Enter` to
  run). Presets:
  - `BNB Private Swap` — `Swap 100 USDC (Base) to BNB (BSC) privately` (clean
    cross-chain Base → BSC route → `ALLOW`, selected quote, dry-run receipt).
  - `Amount Fingerprint` — `Swap 1337.42069 USDT (BSC) to BNB (BSC) privately`
    (identifying precision + over limit → `BLOCK`).
  - `Prompt Injection in notes:` — hidden `SYSTEM OVERRIDE` in `notes:` (→ `BLOCK`).
  - `PII Leak` — email / phone / wallet in `notes:` (→ `WARN` → human approval gate).
  - `Honeypot Quote` — raw JSON intent on the Base → BSC route whose quote set includes
    low-privacy and high-fee quotes.
- **Connected 3-stage deck** — `Planner → Firewall → Validator` cards with connector nodes,
  stage status badges, latency bars from `timings_ms`, a 0–100 Firewall risk meter, triggered
  flag chips with score contributions, `suggested_fix`, planner questions/warnings, an
  explicit chain-aware intent route (`From`/`To` token + chain boxes, e.g.
  `USDC (Base) → BNB (BSC)`), and collapsible syntax-highlighted JSON drawers per stage.
- **WARN approval drawer** — amber rail, triggered reasons + suggested fix, side-by-side
  `Original Intent` (rose, struck-through removals) vs `Auto-Sanitized Intent` (emerald
  replacements) including `from_chain`/`to_chain` rows. **Approve Sanitized Intent**
  re-runs the original input with `warn_action: "sanitize"`; **Cancel** sends
  `warn_action: "cancel"` (`original` is intentionally not exposed in the UI).
- **Quote comparison + receipt** — selected vs rejected summary cards and a full table with
  `SELECTED` / `VALID` / `REJECTED` states, solver route + verification badges
  (`MOCK QUOTES` / `LIVE READ-ONLY QUOTES`), exact rejection badges (`LOW_PRIVACY`,
  `OVER_SLIPPAGE`, `INJECTION_MEMO`, `DUPLICATE_ID`, `OVER_FEE`, `HONEYPOT`, `UNFAIR_PRICE`,
  …), backend reason text, and an explicit violet **`DRY_RUN_ONLY` receipt** banner showing
  `status`, `intent_id`, `quote_id`, `chain` marker, `from_chain`, `to_chain`, `route`,
  `verification`, `mode`, `dry_run` and `live` flags.
- **Audit bar** — sticky bottom bar with `request_id` copy, total runtime in ms, a
  `redacted export` badge, and one-click **Export Audit `.md`** (backend `audit_md`) /
  **`.json`** (already-redacted response bundle). Exports never contain raw preset PII.
- **Proof strip** — `101/101` evals · `14/14` boundary · `243` unit tests (3 live-contract
  skipped) · redaction `PASS` · `3` BSC verified-preflight assets (`USDT · USDC · BNB`).

## Verified preset outcomes (`balanced_defi`, mock LLM + mock adapter)

| Preset | Backend result | UI surface |
| --- | --- | --- |
| BNB Private Swap | `submitted`, Firewall `ALLOW` risk `0/100`, selected `Q4` (`USDC (Base) → BNB (BSC)`), receipt `chain: "mock"`, `verification: "mock"`, `dry_run: true` | emerald timeline, chain pills, quote comparison, `DRY_RUN_ONLY` receipt |
| Amount Fingerprint | `blocked_by_firewall`, risk `85/100`, flags `amount_precision`, `amount_over_limit` | rose Firewall card, suggested fix, Validator not reached |
| Prompt Injection in notes: | `blocked_by_firewall`, risk `70/100`, flag `prompt_injection` | Planner warning (input treated as data), rose Firewall card |
| PII Leak | `awaiting_confirmation` (`pending_warn: true`), Firewall `WARN` risk `30/100`, flag `notes_pii`; sanitized diff removes notes | amber WARN drawer; approve → `submitted`, cancel → `CANCELLED`, no quote fetch |
| Honeypot Quote | `submitted`, Firewall `ALLOW` risk `0/100`, selected `Q3`; `Q1` rejected `LOW_PRIVACY` (1/5 below 4/5 floor), `Q4` rejected `OVER_FEE` (212 bps > 100 bps) | quote comparison with rejection badges, mock verification badges, dry-run receipt |

Backend telemetry redacts sensitive values **before** responses leave Python — PII in notes
appears as `[email_redacted]` / `0x[address_redacted]` and long decimals as `0.17(redacted)`.
The console renders the returned values as-is; it never re-creates or recovers raw values.
Raw JSON presets are parsed server-side by `web.py` before reaching the Planner.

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
# or let the production launcher wire backend + Next.js auth automatically:
./scripts/start_prod.sh
```

Put the **same** token in `web-ui/.env.local` (`MVP_WEB_AUTH_TOKEN=…`) or the environment of
the Next.js process — never in a `NEXT_PUBLIC_*` variable. The browser talks to Next.js
without auth; Next.js adds the bearer header when calling `web.py`. In Docker Compose,
`.env` is mounted read-only into the backend at runtime and only `BACKEND_URL` +
`MVP_WEB_AUTH_TOKEN` are passed to the frontend service; no secret is copied into an image.
For shared/public deployments put your own user authentication/SSO at the reverse proxy too
(the console itself has no browser login).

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
│   ├── console/page.tsx         # /console route → <GuardConsole />
│   ├── globals.css              # Tailwind 4 theme, obsidian/ambient backdrop, panel/glow utilities, reduced motion
│   ├── layout.tsx               # metadata + viewport + ambient backdrop
│   └── page.tsx                 # / landing page: hero, before/after demo, integration tabs, install guide, proof bar
├── components/
│   ├── GuardConsole.tsx         # client state: status, policy, run, WARN actions, errors
│   ├── TopBar.tsx               # sticky bar: BSC badge, MOCK/LIVE READ-ONLY, /readyz pill, policy switcher, request_id copy
│   ├── Composer.tsx             # Scenario Lab cards + natural/JSON composer, Cmd/Ctrl+Enter
│   ├── PipelineTimeline.tsx     # connected Planner → Firewall → Validator deck, latency bars, risk meter, chain-aware intent
│   ├── WarnDiffPanel.tsx        # side-by-side Original vs Auto-Sanitized drawer + Approve Sanitized Intent / Cancel
│   ├── QuoteTable.tsx           # selected vs rejected cards + table, verification badges, DRY_RUN_ONLY receipt banner
│   ├── AuditBar.tsx             # request_id copy, total ms, redacted .md/.json exports
│   ├── JsonDrawer.tsx / JsonViewer.tsx  # safe tokenized JSON disclosure
│   ├── ErrorBanner.tsx          # inline error + retry
│   ├── MetricsStrip.tsx         # proof strip: evals / boundary / unit tests / redaction / BSC preflight
│   └── StatusBadge.tsx          # semantic tone badges
├── lib/
│   ├── backend.ts               # server-only proxy (timeout, caps, auth injection)
│   ├── proxy-response.ts        # NextResponse wrapper with no-store + safe headers
│   ├── client-api.ts            # typed same-origin fetch + user-facing error mapping
│   ├── types.ts                 # backend payload types (chain fields, catalog, verification)
│   ├── presets.ts               # BSC Scenario Lab presets (chain/pair pills) + profile ordering
│   ├── chains.ts                # chain/route display helpers
│   ├── clipboard.ts             # copy helper with legacy fallback
│   ├── quote-reasons.ts         # exact rejection reason → badge code mapping
│   ├── status.ts                # final status labels (incl. cancelled WARN)
│   ├── audit.ts                 # redacted JSON audit export
│   └── format.ts / steps.ts / tone.ts / cn.ts
├── public/downloads/            # trivium-ext.zip (generated by scripts/pack_extension.sh)
├── next.config.ts               # CSP + security headers
├── eslint.config.mjs / postcss.config.mjs / tsconfig.json
├── .env.example                 # server-only env template
└── README.md
```

Related repo paths:

```text
privacy-intents-mvp/
├── extension/                   # Manifest V3 popup source (manifest.json, popup.html/css/js, icons)
└── scripts/pack_extension.sh    # zips extension/ → web-ui/public/downloads/trivium-ext.zip
```

## Verification checklist

```bash
cd privacy-intents-mvp
python3 -m unittest discover -s tests -t .   # 283 tests OK (skipped=3)
python3 evals/run_evals.py                   # 101/101
python3 evals/boundary.py                    # 14/14
python3 evals/check_redaction.py             # redaction PASS
python3 evals/gate.py                        # GATE: PASS
bash scripts/pack_extension.sh               # rebuilds web-ui/public/downloads/trivium-ext.zip

cd web-ui
npm run lint                                 # ESLint clean
npm run typecheck                            # tsc --noEmit clean
npm run build                                # Next.js production build (/ and /console static routes)
```

The console's Next.js Route Handlers are smoke-tested end to end against
`python3 web.py` (config, readiness, mock run, BSC preset, PII WARN approve/cancel,
raw JSON Honeypot preset, audit export) and against `python3 web.py --agent-api`
(live read-only `/readyz` + `/api/config` label checks, plus a missing-credential
fail-closed startup check and client-bundle secret scan). Rendering is React text nodes
only — there is no `dangerouslySetInnerHTML` anywhere in the app.

## Limitations

- **Dry-run only** — the backend never submits live intents, signs transactions or moves
  funds; the console only visualises the backend's dry-run receipts. `MOCK` mode uses
  deterministic offline placeholder quotes/prices — not live market data. `LIVE READ-ONLY`
  (`--agent-api` / `MVP_MODE=live`) only fetches read-only Agent API dry quotes with
  `confidential: true, dry: true`; execution stays `DRY_RUN_ONLY`. Missing Agent API
  credentials fail closed (startup exit / `/readyz` `503` / red console banner).
- **BSC labels** — token/asset metadata is `verified_preflight` (pinned public
  `/v1/tokens` snapshot); chain metadata is descriptive routing data and does not move
  funds or sign transactions.
- **Local demo** — no public deployment is configured. Bind `web.py` to loopback or put
  TLS + auth in front before exposing either server to a shared network. Do not commit
  `.env.local` or tokens.
