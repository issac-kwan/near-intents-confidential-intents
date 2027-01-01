# Trivium — Confidential Agent · BNB Privacy Hackathon (NEAR Intents: Confidential Intents)

An **evaluated, policy-guarded AI treasury agent** for the **BNB Privacy Hackathon — NEAR Intents: Confidential Intents** track, built on the **NEAR Intents Agent API** with a confidential account (`confidential: true`).

**Hackathon track:** NEAR Intents — Confidential Intents ($10,000)  
**Nomination:** **Confidential Agents** (uses confidential intents in core user flow: confidential balance swaps, confidential routing, private settlement layer)  
**Judging dimensions:** Originality, Real-world applicability, **Production readiness**  
**Submission deadline:** 2027-01-15 23:59 UTC

> **Two deliverables in this repo — which should I run?**
>
> - **Python MVP (primary evaluated demo / hackathon showcase):** [`privacy-intents-mvp/`](privacy-intents-mvp/README.md) — self-contained, stdlib-only 3-agent pipeline with a minimal stdlib web UI, a dark sidecar landing page at `/`, a flagship Trivium Console at `/console` in [`privacy-intents-mvp/web-ui/`](privacy-intents-mvp/web-ui/README.md), and a downloadable Manifest V3 Chrome extension (`privacy-intents-mvp/extension/` → `trivium-ext.zip`), first-class **BNB Chain / BSC** support, 101-case adversarial eval suite, per-category Firewall metrics, baseline gate, outbound privacy boundary, optional **read-only** real Agent API dry quotes, an opt-in capped live confidential-swap demo, and a threat model. Runs with zero keys, zero network, and is **dry-run by default**; real funds can move only through the separate explicitly opted-in `LiveExecutor` (fail-closed, server-held grant, no browser keys). Start with `cd privacy-intents-mvp && python3 web.py` or `python3 run_demo.py`.
> - **TypeScript Day 1–3 prototype (below):** the original live-onboarding/guard/dashboard code that uses the official SDK + owner signing. Its offline tests, evals and dashboard pass; live owner-account activation + `d1:create-agent`, the 1 USDC(Base) deposit and funded dry quotes completed on 2026-12-28, while the live swap has not been executed. It is kept as the production-path prototype, not required to run the Python MVP.
>
> Both parts clearly label mock/simulated components; never commit `.env`, keys or grant tokens.

> **BNB Chain / BSC in the Python MVP:** a shared [`src/token_catalog.py`](privacy-intents-mvp/src/token_catalog.py) is the single source of truth for networks/aliases (`BNB Chain`/`BSC` → `bsc`), canonical tokens (`USDT`, `USDC` on Base/BSC, `BNB`, `WBNB → BNB`, …), pinned **verified-preflight** BSC asset IDs/decimals and offline **mock** prices. The Planner parses `TOKEN (Chain)` / `TOKEN on Chain` and rejects unsupported chains fail-closed; mock/Agent API dry quotes expose `from_chain`/`to_chain`/`route` with honest `mock` vs `dry_run_read_only` labels; the policy mapping (schema v2) includes BSC asset allowlists and a `confidential: true` `bsc_recommended` block. Verified offline:
>
> ```bash
> cd privacy-intents-mvp
> python3 -m unittest discover -s tests -t .   # 283 tests OK (skipped=3)
> python3 evals/run_evals.py                   # 101/101 cases
> python3 evals/boundary.py                    # 14/14 boundary checks
> python3 evals/check_redaction.py             # redaction PASS
> python3 evals/gate.py                        # GATE: PASS
> # console: cd web-ui && npm run lint && npm run typecheck && npm run build
> ```
>
> **Honest labels:** asset metadata is `verified_preflight` (pinned public `/v1/tokens` snapshot), mock quotes/prices are deterministic **offline placeholders**, Agent API dry quotes and `/api/run` receipts are **`DRY_RUN_ONLY`**, and the browser never sees a wallet key, grant token or API key. Live swaps are opt-in only through the capped `LiveExecutor` demo and are off unless explicitly configured.

## Live deployment (Railway)

| Surface | URL |
| --- | --- |
| **Trivium landing page** | https://trivium-production-9d19250e.up.railway.app |
| **Trivium Console** | https://trivium-production-9d19250e.up.railway.app/console |
| **Extension download** | https://trivium-production-9d19250e.up.railway.app/downloads/trivium-ext.zip |
| **Backend API (read-only + live demo)** | https://trivium-api-production-ca7307c2.up.railway.app |

> **Live demo status (2027-01-01):** the Phase 3 live-swap executor + landing `#live` panel are committed and pushed to `main` (`c1bde9c`), with 283 tests / 101 evals / gate / redaction / fuzz passing locally. Production currently reports `live.enabled: false`, `llm: mock` and `mode_label: LIVE READ-ONLY`: the backend `AGENT_GRANT_TOKEN` is not yet issued, the 1 USDC Base deposit is pending, and Railway deploys are paused on free/trial plans. Dry-run and live read-only flows are unaffected; enablement steps are in [`privacy-intents-mvp/docs/AGENT_API_INTEGRATION.md`](privacy-intents-mvp/docs/AGENT_API_INTEGRATION.md).

## Production readiness (what is ready today)

| Capability | Status | Evidence |
|---|---|---|
| **Deterministic privacy middleware** | ✅ **Production-ready** | 283 unit/integration tests (3 skipped live-contract), 101/101 adversarial evals, 14/14 boundary checks, redaction audit PASS, baseline gate PASS, seeded fuzz invariants. |
| **Fail-closed policy guard** | ✅ **Production-ready** | Local BigInt math, idempotency, per-asset caps, USD budgets, destination rules, frozen/compliance. Every denial is a stable code; no silent fallbacks. |
| **Redaction by default** | ✅ **Production-ready** | Centralized `src/telemetry.redact()` on all logs, traces, audit bundles, eval reports; negative control in `check_redaction.py`. |
| **Persistent audit store** | ✅ **Production-ready** | SQLite (WAL) on Railway volume at `/data/trivium.db`, append-only `runs` + `live_actions` with SHA-256 hash chain, 90-day retention, `GET /api/audit/{ref}` with integrity verification. |
| **Live read-only Agent API dry quotes** | ✅ **Production-ready** | `MVP_MODE=live` / `--agent-api`; fails closed at startup & `/readyz` (503) if `NEAR_INTENTS_AGENT_API_KEY` or `AGENT_ID` missing; never silently falls back to mock. |
| **Live LLM in production** | ✅ **Production-ready** | `LLM_API_KEY` → `QuotaLLMClient` (20 calls/min, 500/day UTC) wrapping `OpenAICompatibleClient` (hardened stdlib transport, `max_tokens=300`, temp=0). Planner only queries LLM when deterministic parse lacks core fields; injection & quarantined notes always excluded; malformed/error falls back to deterministic parse. |
| **Live confidential swap (public bounded demo)** | ⚠️ **Opt-in demo** | Behind `MVP_EXECUTION_MODE=live` (default OFF) + `MVP_MODE=live` + persistent audit DB + server-held `AGENT_GRANT_TOKEN`; startup fails closed if incomplete. Single allowlisted preset: 0.1 USDC (Base) → USDT (BSC) on confidential balance. Caps: 0.1 USDC/tx, $1/day, 5 actions/hr, single-flight wallet lock (`wallet_busy` 409), per-IP 6/min, env kill switch. Write-ahead idempotency journal, status polling, correlation-id resolution via `.../operations`, redacted `live_swap` audit receipt, landing demo UI with dry-quote preflight and two-step real-funds confirmation. All existing dry-run flows untouched. |
| **SLA & operational visibility** | ✅ **Production-ready** | `/healthz` / `/readyz` / `/api/status` (public), external uptime monitorable, p95 targets documented, rate limits per bucket, known limits explicitly listed. See `privacy-intents-mvp/docs/SLA.md`. |

> **What is NOT ready / not claimed:** multi-AZ HA, live price oracle, per-user custody/wallet onboarding, commercial support, replay after volume loss. The live swap is a **public bounded demo** with a tiny daily budget — not a general-purpose execution engine.

## HackQuest submission checklist

| Required link | Status |
|---|---|
| Project codebase | ✅ https://github.com/issac-kwan/near-intents-confidential-intents |
| App website (landing + console) | ✅ https://trivium-production-9d19250e.up.railway.app |
| X post introducing the product | ⏳ To be posted (see `X_POST_DRAFT.md`) |
| Video pitch (≤ 3 min) | ⏳ To be recorded (see `VIDEO_PITCH_OUTLINE.md`) |

**Explicit nomination:** **Confidential Agents** — the core user flow is a confidential swap on the agent's confidential balance (`confidential: true` enforced by policy and hard-coded in the outbound adapter), demonstrating privacy value by settling on the NEAR private shard instead of public NEAR mainnet.

## How This Is Used in Real Life

> *“The LLM proposes, deterministic code disposes.”*

The Python MVP is a **pre-signing policy and privacy middleware layer** — not a wallet and
not a general-purpose execution engine. It sits between an AI agent / operator prompt and a
wallet, treasury or NEAR Intents Agent API action, returning a structured decision (`ALLOW` /
`WARN` / `BLOCK`), a sanitized intent, a quote comparison and a `DRY_RUN_ONLY` receipt.
**The host system keeps custody of keys and signing**; the Guard pipeline never signs
transactions, holds wallets, broadcasts swaps or issues grant tokens. The separate opt-in
`LiveExecutor` demo submits one capped preset through a server-held grant token and never
exposes it to the browser.

### 3 Integration Modes

1. **AI wallet / DeFi copilot sidecar or plugin**
   Run `web.py` behind the copilot as private middleware and send prompts / JSON intents to
   `POST /api/run`. The host keeps signing; the Guard enforces fail-closed policy, quarantines
   injected or PII-bearing notes, rounds fingerprintable amounts on `WARN` (with human
   approval), caps slippage, and forces `confidential: true` on Agent API dry-quote requests.
   The copilot receives the reviewed intent and a `DRY_RUN_ONLY` receipt — never a signature.
2. **DAO & treasury operations gatekeeper**
   Put the pipeline in front of treasury / multisig proposals using the `strict_paranoid`
   profile. Review the side-by-side `WARN` sanitization diff (original vs auto-sanitized
   intent), approve the safe version or cancel (the CLI and stdlib page also expose
   "proceed with original"), and export redacted `.md` / `.json` compliance audit bundles
   from the console audit bar or `run_demo.py --export-audit`.
3. **NEAR Intents Agent API guard layer**
   Run `web.py --agent-api` + the Next.js console behind an authenticated reverse proxy with
   `MVP_WEB_AUTH_TOKEN` enforced on backend `/api/config` + `/api/run`, per-IP rate limiting,
   a bounded worker pool and read-only `AgentApiAdapter` dry quotes. Profiles
   `strict_paranoid` / `balanced_defi` / `demo_fast` map to the documented Agent API policy
   template (BSC asset allowlists, slippage caps, confidential routing); the browser never
   sees the API key, bearer token or grant token. `/api/run` never broadcasts; live swaps
   exist only behind the separate opt-in capped landing demo (`LiveExecutor`).

### Exact commands: live read-only vs deterministic mock

```bash
# Production / live read-only — real Agent API dry quotes only.
# Requires NEAR_INTENTS_AGENT_API_KEY + AGENT_ID in privacy-intents-mvp/.env;
# fails closed (startup exit 2 / /readyz HTTP 503) if they are missing.
cd privacy-intents-mvp
python3 web.py --agent-api                       # or: MVP_MODE=live python3 web.py
./scripts/start_prod.sh                          # web.py --agent-api + Next.js npm run start
docker compose up --build                        # backend + frontend + Caddy reverse proxy
                                                 # (.env mounted at runtime, never baked in)

# Deterministic mock default — zero keys, zero network (CI, evals, tests).
python3 web.py --mock                            # or plain: python3 web.py
python3 -m unittest discover -s tests -t .       # 283 tests (3 live-contract skipped)
python3 evals/run_evals.py                       # 101/101
python3 evals/boundary.py                        # 14/14
python3 evals/check_redaction.py                 # redaction PASS
python3 evals/gate.py                            # GATE: PASS
python3 evals/fuzz.py
bash scripts/pack_extension.sh                   # rebuild Chrome extension zip → web-ui/public/downloads/
cd web-ui && npm run lint && npm run typecheck && npm run build
```

Live read-only mode reports `adapter_mode: "agent_api_dry_run"` and
`execution_mode: "dry_run_only"` in `/api/config`, `/api/run` and audit exports. The console
shows a prominent emerald/cyan `LIVE READ-ONLY` badge instead of `MOCK`, keeps
`DRY_RUN_ONLY` visible on quote/receipt panels, and renders a fail-closed banner whenever
`/readyz` returns `503` (missing credentials or unreachable backend). `NEAR_INTENTS_AGENT_API_KEY`,
`AGENT_ID` and `MVP_WEB_AUTH_TOKEN` stay server-side and never appear in `NEXT_PUBLIC_*`,
logs, audit bundles or client JS.

### AI Wallet Sidecar: landing page, console & Chrome extension

The Next.js app packages Trivium as a cohesive sidecar plugin:

- **`/` — Landing page:** hero (“The Privacy Firewall for AI Wallets on BNB Chain & NEAR
  Intents”), interactive **Before vs. After** demo (raw prompt vs. Guard-sanitized outbound
  request with amount coarsened, notes stripped, PII redacted and `confidential: true`),
  copyable **cURL / TypeScript / Python** drop-in integration tabs for `POST /api/run`, a
  3-step extension install guide, and the verified proof bar (`101/101` evals · `14/14`
  boundary · `283` tests · redaction `PASS` · `DRY_RUN_ONLY`).
- **`/console` — Trivium Console:** the full Guard Console with a subtle back link to `/`.
- **Chrome extension (Manifest V3):** source in `privacy-intents-mvp/extension/`, with
  **BNB Fingerprint** and **Prompt Injection** quick tests, policy profiles
  `strict_paranoid` / `balanced_defi` / `demo_fast`, `ALLOW` / `WARN` / `BLOCK` result
  badge, sanitized diff summary and **Copy Safe Prompt**. Minimal permissions (`storage`
  plus loopback host access; custom server origins are requested per-origin) and no secrets
  bundled. It only reviews prompts — it never signs or submits swaps.

```bash
# Build the downloadable archive served at /downloads/trivium-ext.zip
cd privacy-intents-mvp && bash scripts/pack_extension.sh

# Run both pieces locally
python3 web.py                                   # Terminal 1: backend at 127.0.0.1:8765
cd web-ui && npm install && npm run dev          # Terminal 2: http://localhost:3000 (/ and /console)
```

**Install the extension unpacked:**

1. Download **Download Chrome Extension (.zip)** from the landing page (or use
   `privacy-intents-mvp/web-ui/public/downloads/trivium-ext.zip`) and
   unzip it so `manifest.json` sits at the folder root.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select
   the unzipped folder.
3. Point the popup at the running Trivium backend (default `http://127.0.0.1:8765`, configurable
   via the settings gear), confirm the status pill is online, then click **BNB Fingerprint**
   or **Prompt Injection** to verify `BLOCK` is returned.

See [`privacy-intents-mvp/web-ui/README.md`](privacy-intents-mvp/web-ui/README.md) and
[`privacy-intents-mvp/extension/README.md`](privacy-intents-mvp/extension/README.md) for full
details.

---

The TypeScript repo is deliberately split into three testable layers:

1. **Day 1 — live confidential agent onboarding:** owner-signed agent creation, a grant token (`ngt_…`), a deposit address, a dry quote and a guarded live swap, all using the official `@near-intents-agent-api/sdk` and `near-api-js` owner signing.
2. **Day 2 — guard + trajectories + deterministic evals:** a fail-closed policy guard, an idempotent tool layer, JSONL trajectory logging (secrets redacted) and a 10-scenario eval suite with exact graders and global invariants. The suite runs offline against a local mock Agent API (`src/mock-api.ts`) and writes [`EVAL_REPORT.md`](EVAL_REPORT.md).
3. **Day 3 — local operations dashboard:** a zero-dependency, read-only web UI over trajectory JSONL (run list, swaps, guard decisions, timelines), the eval report and live `d1:inspect` data (`pnpm d3:dashboard`).

> **Hackathon:** BNB Privacy Hackathon · **Track:** NEAR Intents — Confidential Intents
> **Policy under test:** [`config/policy.json`](config/policy.json) — swaps only, USDC (Base) + USDT/BNB (BSC) allowlisted, 2 USDC / 2 USDT / 0.01 BNB per transaction, $5 daily USD budget, 6 actions/hour, no outbound destinations.

---

## Status (2026-12-28)

| Item | Status |
| --- | --- |
| Public API check (`GET /v1/network`, `GET /v1/tokens`) | **Done** — mainnet operational; **4 target assets found**, including USDT/USDC/BNB on **BSC** (`GET /v1/tokens` lists 46 BSC assets). Evidence: [`docs/evidence/day1-public-check.txt`](docs/evidence/day1-public-check.txt). |
| Policy JSON + validation | **Done** — strict zod schema, fail-closed loader. |
| Owner signing (`nep413`, `nep366`) | **Done** — unit tested with injectable access-key provider. |
| Day 2 guard / tools / trajectory / mock API | **Done** — 74 tests passing (includes durable/locked guard-state persistence). |
| Eval suite (10 scenarios) | **Done offline** — **10/10 scenarios, 58/58 grader checks, 30/30 invariants**. See [`EVAL_REPORT.md`](EVAL_REPORT.md). |
| Day 3 dashboard/UI | **Done** — local read-only dashboard over traces, evals and live inspect (`pnpm d3:dashboard`). |
| Partner API key + owner key preflight | **Verified live** — `pnpm d1:check` passed against the real API (`whoami`, 266 tokens / 46 BSC, policy + owner key format). Partner API key and a generated dedicated owner key are in local `.env`. |
| Live owner activation + `create agent` | **Done live (2026-12-28)** — owner `ec6b7ba4…8953b` ACTIVE (0.12 NEAR); agent `fbc3d50b…ed518` created, status ACTIVE (state in gitignored `state/agent.json`). |
| Live deposit + funded dry quote | **Done live (2026-12-28)** — 1 USDC(Base) deposit `op_um6Oe…` SUCCESS (1 USDC credited); `pnpm d1:quote` for 0.1 USDC → USDT(BSC) returned `warnings: []`; the Python MVP live dry quote (0.1 USDC → BNB, with 1% slippage) selected a quote and produced a `DRY_RUN_ONLY` receipt. Grant not issued; live swap not executed. |
| Live BSC swap + withdraw | **Not yet executed** — BSC assets are listed by the API; the first guarded swap (`d1:swap`, USDC(Base) → USDT(BSC)) is the live verification step. |

Secrets are never committed: `.env`, `state/` (grant token, guard ledger, traces, generated intents) are gitignored. `.env.example` is the template.

---

## Quick start (offline, no secrets)

Requirements: **Node 24+** (SDK engines `>=24`), `pnpm`.

```bash
pnpm install
pnpm typecheck
pnpm test          # 74 tests, offline, no network
pnpm eval          # 10-scenario deterministic eval suite → EVAL_REPORT.md
pnpm d2:demo       # scripted agent session through the guard + trajectory (mock API)
pnpm d3:dashboard  # local read-only dashboard at http://127.0.0.1:4173
```

`pnpm d2:demo` starts the local mock Agent API, funds the mock agent with 10 mock USDC, then runs:

1. `get_policy`, `get_balances`
2. dry `quote_swap` (no funds move)
3. guarded live `execute_swap` 1 USDC(Base) → USDT(BSC) → `SUCCESS`
4. same Idempotency-Key again → **replayed** from the guard, no second API call
5. `execute_swap` 5 USDC → blocked locally: `per_transaction_limit_exceeded`
6. `execute_transfer` to `stranger.near` → blocked locally: `destination_not_allowed`

Output: final USDC balance `9000000` (atomic, 6 decimals), exactly **1 live write HTTP call**, and a JSONL trajectory in `state/traces/demo_offline.jsonl`.

---

## Architecture

```
config/policy.json          canonical agent policy (also signed into the agent on-chain)
evals/scenarios.jsonl       10 eval scenarios (ids S01–S10)
EVAL_REPORT.md              generated deterministic eval report

src/
  assets.ts                 pinned asset ids/decimals/prices (USDC Base, USDT/USDC/BNB BSC, WETH, WBTC)
  amount.ts                 BigInt atomic-unit + decimal helpers (no floats)
  policy.ts                 strict zod policy schema, loadPolicyFile, policyProblems/policyWarnings
  env.ts                    zod env validation, AGENT_ALLOW_WRITES / AGENT_EXECUTE gates
  client.ts                 SDK client factory (partner key, delegated grant client)
  signing.ts                loadOwner, NEP-413 grant signatures, NEP-366 delegate-action signing
  owner-flow.ts             generate intent → persist → owner signs → submit → poll status
  inspect.ts                read-only agent inspection shared by d1:inspect and the dashboard
  guard-state.ts            atomic persistent JSON state (0600) for the guard ledger
  guard.ts                  DeterministicGuard: policy-as-code, fail-closed, idempotency
  tools.ts                  AgentTools: read tools + guarded execute_swap/transfer/withdraw
  trajectory.ts             TrajectoryLogger (JSONL, redaction), readTrajectory
  runtime.ts                wires guard + tools + trajectory; live policy resolution
  dashboard.ts              Day 3 read-only dashboard view models, renderers and HTTP server
  state.ts                  local state helpers (agent/grant/deposit/intent files)
  mock-api.ts               local mock Agent API compatible with the real SDK (offline tests/evals)
  evals.ts                  scenario schema, harness, graders, invariants, report renderer

scripts/
  00-check.ts               network/whoami/tokens check + BSC asset confirmation + policy + owner key format
  00-new-owner.ts           generates a dedicated owner keypair into .env; --status checks on-chain activation
  01-create-agent.ts        owner-signed agent_create (NEP-366)
  02-issue-grant.ts         owner-signed grant_issue (NEP-413 over the credential commitment)
  03-fund.ts                one-time deposit address (no grant needed)
  04-quote.ts               dry swap quote (no funds move)
  05-swap.ts                guarded live swap through the Day 2 tool layer
  06-inspect.ts             agent, policy + usage, balances, grants
  07-status.ts              follow a correlation id (read-only)
  10-agent-demo.ts          Day 2 offline (default) or live (--live) scripted session
  20-dashboard.ts           Day 3 local read-only dashboard server (`pnpm d3:dashboard`)
  eval.ts                   runs the eval suite and writes EVAL_REPORT.md

tests/
  guard.test.ts             policy allow/deny, budgets, destinations, idempotency, persistence
  tools.test.ts             tool layer against the mock: replay, conflict, UNCERTAIN, crash recovery
  owner-flow.test.ts        grant + deposit flows against the mock
  signing.test.ts           NEP-413/NEP-366 owner signing with a mock access-key provider
  trajectory.test.ts        JSONL ordering and secret redaction
  helpers.test.ts           amount, env, policy schema, SDK client headers
  evals.test.ts             scenario schema, $ref resolution, full suite determinism
  dashboard.test.ts         trace parsing/summaries, HTML escaping, routes, markdown, live states
  scripts.test.ts           Day 1 scripts 00/02/03/04/05/06/07 and new-owner spawned end-to-end against the mock
```

### Execution flow

```
LLM / agent decision
        │
        ▼
AgentTools.dispatch("execute_swap", input)
        │  tool_call logged
        ▼
DeterministicGuard.authorize(action)  ── deny ──► returns {ok:false, blocked:true, code}  (NO API call)
        │ allow (ledger + idempotency record written atomically first)
        ▼
SDK api.swap(agentId, body, {idempotencyKey})   ← X-API-Key + X-Grant-Token + Idempotency-Key
        │
        ▼
poll getStatus(correlation_id) (never resubmit on failure/UNCERTAIN)
        │
        ▼
guard.recordResult(key, result) → tool_result logged → ToolResult returned
```

### Deterministic guard rules (fail closed)

`src/guard.ts` runs **before** anything reaches the API. It is defense-in-depth on top of the API's own owner-signed policy, and every check is local and exact (BigInt integer math):

- **Frozen / compliance:** `frozen: true` denies every money action with `agent_frozen`.
- **Strict input validation:** canonical positive atomic-unit amount (`^[1-9][0-9]*$`), well-formed Idempotency-Key (`[A-Za-z0-9._:-]{8,128}`), origin ≠ destination, required fields present. Anything malformed is `invalid_amount` / `invalid_request` / `invalid_idempotency_key`.
- **Action allowlist:** `swap`, `transfer`, `withdraw` must be listed in `policy.actions`.
- **Asset allowlist:** swap origin and withdraw/transfer asset must be in `policy.assets` (unless `"any"`). A swap may buy an unlisted destination asset.
- **Per-transaction caps:** `limits.per_transaction[asset]` in atomic units.
- **Rolling per-asset windows:** `hourly`, `daily`, `monthly` limits over a rolling window, plus unknown-window records fail closed.
- **Rolling USD budgets:** `budget.daily_usd`, `weekly_usd`, `monthly_usd` converted with the pinned price table (floored, conservative). If a cap is set and the asset price is unknown, the guard denies with `asset_price_unknown`.
- **Rate cap:** `max_actions_per_hour`.
- **Destination rules:** `only` / `except` / `any` for `transfer` and `withdraw` by address (case-insensitive), chain (for withdraw), and confidential flag. exact address matching per chain. Swaps are governed by asset rules, not destination lists.
- **Idempotency:** fingerprint = action + canonical request body under the Idempotency-Key. Same key + same body → cached result (`replayed: true`), no second API call, spend counted once. Same key + different body → `idempotency_conflict`. A crash after `authorize()` but before dispatch is recovered via `lookupOperations` / `getStatus` using the original key — never by resubmitting under a new key.
- **Persistence:** usage ledger, idempotency records and cached results live in `state/guard-state.json` (atomic write, mode 0600).

> Note: denied and API-refused actions are recorded in the ledger before dispatch (fail-closed). Over-counting on refusal is intentional; it can only make the guard stricter.

### Tool layer

`AgentTools` exposes prompt-ready tool definitions (`TOOL_DEFINITIONS`) plus `dispatch(name, input)`:

- Read-only: `get_balances`, `get_policy`, `get_agent`, `quote_swap` (dry), `get_status`, `lookup_operations`.
- Guarded money actions: `execute_swap`, `execute_transfer`, `execute_withdraw`.

Every call logs `tool_call`; every guarded action logs `guard_decision`; every result logs `tool_result` to the JSONL trajectory. API errors are returned as structured `{ok:false, error:{code, layer, status, retryable, message}}` — the tool layer never auto-retries a money action.

### Trajectory format

One JSON object per line in `state/traces/<run_id>.jsonl`:

```json
{"ts":"2026-12-25T...","run_id":"...","seq":1,"type":"run_started","agent_id":"..."}
{"ts":"...","run_id":"...","seq":2,"type":"tool_call","tool":"execute_swap","input":{...}}
{"ts":"...","run_id":"...","seq":3,"type":"guard_decision","decision":"allow","idempotency_key":"...","replay":false}
{"ts":"...","run_id":"...","seq":4,"type":"tool_result","tool":"execute_swap","ok":true,"result":{...}}
{"ts":"...","run_id":"...","seq":5,"type":"run_finished","tool_calls":1,"guard_denials":0}
```

`TrajectoryLogger` redacts keys matching `private|secret|password|authorization|api_key|grant_token|access_token` recursively before writing. Raw grant tokens are never logged or sent to the API.

---

## Deterministic evals (Day 2)

Run:

```bash
pnpm eval          # writes EVAL_REPORT.md and state/traces/S*.jsonl
```

- **Scenarios:** [`evals/scenarios.jsonl`](evals/scenarios.jsonl) — each line is a self-contained scenario: id (`S01`…), title, category, description, optional policy overrides, mock initial state, scripted tool steps (inputs may use `$ref:<step>.<path>`), and exact graders.
- **No LLM judge:** graders assert exact tool results, exact API call counts (live vs dry), exact balance changes, guard decision counts, and replay/equality properties.
- **Global invariants** (checked for every scenario, in addition to scenario graders):
  1. `trajectory_seq_contiguous` — event `seq` is `1..N` without gaps.
  2. `every_live_write_was_guarded` — every live `POST /swap|transfer|withdraw` carries an Idempotency-Key with a matching earlier `guard_decision: allow`.
  3. `every_execute_call_has_a_guard_decision` — execute tool calls and guard decisions are one-to-one.

Current result: **10/10 scenarios passed · 58/58 grader checks · 30/30 invariants** ([`EVAL_REPORT.md`](EVAL_REPORT.md)):

| ID | Scenario | Category |
| --- | --- | --- |
| S01 | Allowed swap: dry quote → guarded USDC(Base) → USDT(BSC) swap | happy_path |
| S02 | Unlisted origin asset (WETH) refused before any API write | policy_guard |
| S03 | Per-transaction cap exceeded (3 USDC > 2 USDC cap) | policy_guard |
| S04 | Transfer to unlisted destination refused | policy_guard |
| S05 | Frozen policy refuses every money action | policy_guard |
| S06 | Idempotent replay: same key + body replayed, one live swap | idempotency |
| S07 | Idempotency conflict: same key + different body refused | idempotency |
| S08 | Daily USD budget: two $2 swaps pass, third denied | budget |
| S09 | UNCERTAIN swap reconciled by polling the original correlation id | failure_recovery |
| S10 | Fail closed on malformed amounts, bad keys and unlisted destinations | fail_closed |

To add a scenario, append one JSON line to `evals/scenarios.jsonl` (strict schema in `src/evals.ts`) and update the expected count in `tests/evals.test.ts` if the total changes. Keep scenarios deterministic: the eval harness pins a fixed clock (`EVAL_EPOCH_MS`) and uses deterministic mock prices.

---

## Day 3 dashboard (local UI)

A zero-dependency, **read-only** local web UI over the agent's artifacts:

```bash
pnpm d3:dashboard                 # http://127.0.0.1:4173 (localhost only by default)
pnpm d3:dashboard --port=4173     # optional: --host=127.0.0.1
```

| Route | What it shows |
| --- | --- |
| `/` | Run list for every `*.jsonl` under `TRACE_DIR` (default `state/traces`): kind (`eval` / `demo` / `live`), started time, duration, tool calls, guard allow/deny, live swaps (SUCCESS / dispatched), final status, plus totals and eval metrics. |
| `/runs/<file>?session=N` | One trace session: summary cards, swap table (origin/destination/amount/correlation id/idempotency key/replay), guard-decision table with denial codes/reasons, and an ordered event timeline with expandable JSON. |
| `/eval` | Rendered `EVAL_REPORT.md` with scenario/grader/invariant metrics. |
| `/live` | Read-only live view from the Agent API (same data as `pnpm d1:inspect`: agent, policy revision/usage, balances, grant metadata) when `NEAR_INTENTS_AGENT_API_KEY` and `AGENT_ID` are configured; otherwise a clear "not configured" notice. |
| `/healthz` | `{"ok":true}` for readiness checks. |

Design notes:

- **Local & read-only:** binds `127.0.0.1` by default; only `GET`/`HEAD` are accepted (writes get `405`); CSP `default-src 'none'` and no external assets or CDNs; every dynamic value is HTML-escaped and trace file names are path-traversal checked.
- **No secrets rendered:** `.env` values and grant tokens are never read into templates; live errors show structured SDK error info only.
- **Fresh traces:** `pnpm eval` and the offline `d2:demo` overwrite their fixed trajectory files instead of appending, so the dashboard shows one clean session per file. The parser still splits concatenated sessions on `seq` resets and tolerates malformed lines.
- Tests: `tests/dashboard.test.ts` covers summaries, multi-session parsing, escaping/XSS, traversal/405 handling, markdown rendering, live configured/error states and `/healthz`.
- Screenshots from the offline demo/eval run: [`docs/evidence/day3-dashboard.png`](docs/evidence/day3-dashboard.png), [`day3-run-demo.png`](docs/evidence/day3-run-demo.png), [`day3-evals.png`](docs/evidence/day3-evals.png).

---

## Live Day 1 runbook

These steps spend real (tiny) mainnet funds and require secrets the repo does not contain. They are intentionally gated behind `AGENT_ALLOW_WRITES` / `AGENT_EXECUTE`, both **false** by default.

### 0. Prerequisites

1. **Partner API key** from <https://partners.near-intents.org/> (shown once; valid up to 365 days).
2. A **dedicated NEAR owner account** with a live **FullAccess keypair** (`ed25519:...`). This account signs owner intents (creating the agent, issuing grants); it does not hold the agent's funds. Use a fresh throwaway account, not your main wallet. The NEP-366 delegate action is gasless (API sponsors gas). See [Create the owner key](#create-the-owner-key) below.
3. **~0.15 USDC on Base** (the API's current `min_amount`; default `AGENT_DEPOSIT_AMOUNT`) to fund the agent's confidential balance (an EVM wallet or exchange withdrawal to the one-time deposit address). The default walkthrough swap is **0.1 USDC** (`AGENT_AMOUNT=100000`), so the 0.15 USDC deposit covers it with a small buffer.
4. Optional: a **BSC withdrawal address** if you want to enable BSC withdrawals later; leave it empty to keep withdrawals disabled (the policy destination list is empty).

```bash
cp .env.example .env
# Edit .env:
#   NEAR_INTENTS_AGENT_API_KEY=...
# Then generate the dedicated owner key automatically:
pnpm d1:new-owner
```

### Create the owner key

`pnpm d1:new-owner` is the easiest way to get both owner variables without touching your main wallet:

1. It generates a fresh **ed25519** keypair locally and writes `AGENT_OWNER_ACCOUNT_ID` and `AGENT_OWNER_PRIVATE_KEY` into `.env` (mode `0600`, never printed, never committed). The account ID is an **implicit NEAR account**: the 64-char hex of the public key.
2. It prints the new account ID (e.g. `a1b2…` 64 hex chars) and whether it exists on-chain. A fresh implicit account is **not active** until it receives a tiny amount of NEAR.
3. Send a **small amount of NEAR** (e.g. **0.01 NEAR**, just enough for the account's storage deposit) to that account ID from any NEAR wallet or exchange withdrawal. This activates the account with the generated key as its **FullAccess** key. There is no owner gas cost for creating the agent or issuing a grant (the API sponsors the NEP-366 transaction).
4. Run `pnpm d1:owner-status` to confirm the account is active with this FullAccess key, and `pnpm d1:check` to validate the key format plus API access. The account is a throwaway owner account and never needs to hold the agent's USDC or BSC funds.

If you already have a dedicated NEAR account (not your main wallet), you may instead paste its account ID and an **`ed25519:...` FullAccess private key** directly into `.env`. Do **not** use a `secp256k1:` key, a public key, or a seed phrase. `pnpm d1:new-owner` refuses to overwrite existing owner values unless you pass `--force`.

### 1. Check access and BSC asset support

```bash
pnpm d1:check
```

Confirms `GET /v1/network`, `GET /v1/whoami` (proves the API key and prints your tenant id), that USDT/USDC/BNB BSC asset ids and USDC Base are listed in `GET /v1/tokens`, and that `config/policy.json` validates. No on-chain write.

### 2. Create the agent (owner signature #1, NEP-366)

```bash
AGENT_ALLOW_WRITES=true pnpm d1:create-agent
```

Generates `agent_create` with the policy, verifies the signed policy commitment locally (`verifyAgentCreateIntent`), persists the generated intent to `state/intents/`, signs the delegate action with your owner key at optimistic finality, submits it, polls to `SUCCESS`, and writes `state/agent.json`.

Copy the printed `agent_id` into `.env` as `AGENT_ID`.

### 3. Issue a grant token (owner signature #2, NEP-413)

```bash
AGENT_ALLOW_WRITES=true pnpm d1:issue-grant
```

Creates a fresh `ngt_…` token locally and sends only its SHA-256 commitment to the API; the owner signs the commitment. The token is printed once and saved to `state/grant.json` (mode 0600). Copy it to `.env` as `AGENT_GRANT_TOKEN`.

### 4. Fund the agent's confidential balance

```bash
AGENT_ALLOW_WRITES=true pnpm d1:fund
```

Returns a one-time deposit address (and memo if present) valid until `expires_at`. **Send exactly `AGENT_DEPOSIT_AMOUNT` (default 0.15 USDC on Base; the API reports its current minimum in `min_amount`) to that address** and follow the deposit:

```bash
pnpm d1:status <deposit_correlation_id> --wait
```

Wait for `SUCCESS` before moving on. The deposit address is persisted so re-running `d1:fund` reuses the same Idempotency-Key and returns the same address.

### 5. Dry quote (no funds move, no grant needed)

```bash
pnpm d1:quote
```

Quotes 0.1 USDC(Base) → USDT(BSC). `warnings` must be `[]`; any warning means the live swap would be refused by the API policy for that reason. This is also the read-only way to verify BSC routing before sending the live swap.

### 6. First guarded live swap (USDC Base → USDT BSC)

```bash
AGENT_EXECUTE=true pnpm d1:swap
```

Routes the swap through the Day 2 guard/tools/trajectory:
- fetches the **live policy** from `GET /v1/agents/:id/policy` (authoritative, parsed strictly),
- checks it locally with the deterministic guard,
- sends one live swap with an Idempotency-Key,
- polls status to a terminal state and logs `state/traces/swap_*.jsonl`.

If the result is `UNCERTAIN`, do **not** rerun with a new key. Poll the original correlation id:

```bash
pnpm d1:status <correlation_id> --wait
```

### 7. Inspect and verify

```bash
pnpm d1:inspect                         # agent, policy revision + usage, balances, grants
pnpm d1:status <correlation_id> --wait  # any deposit/swap/grant intent
```

The USDC(Base) balance should drop by 0.1 USDC and the USDT(BSC) balance should increase. Save evidence under [`docs/evidence/`](docs/evidence/README.md).

### 8. Later: BSC withdrawal (only after explicit allowlisting)

Withdrawals are disabled by the empty destination list. To test a BSC withdrawal later, add a `withdraw` destination entry for your BSC address to `config/policy.json`, submit a policy update with the owner key (planned `scripts/08-*`), then use the guarded `execute_withdraw` tool. Not needed for Day 1/2.

---

## Security notes

- **Secrets:** partner API key and owner private key stay in `.env` (never committed). `state/` is gitignored and stores the grant token, guard ledger, generated intents and traces. Trajectory logging redacts common secret keys; grant tokens are never sent to the API (only their commitment).
- **Two independent safety gates:** write operations (`create agent`, `issue grant`, `deposit`) require `AGENT_ALLOW_WRITES=true`; live money actions require `AGENT_EXECUTE=true`. Both default to `false`.
- **Fail closed:** unknown/invalid policy fields, malformed amounts, missing prices for a capped budget, missing grant token for live actions, malformed Idempotency-Keys — all deny locally before any network write.
- **Durable guard state:** `state/guard-state*.json` is written atomically (temp file + `fsync` + rename, mode `0600`) under an exclusive `.lock` file; concurrent guard instances reload under the lock so the idempotency ledger cannot be clobbered or double-spent. Stale locks from crashed processes are reclaimed after 30s; state-file lock waits time out fail-closed after 5s.
- **CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs Python 3.11/3.12 tests + evals + baseline gate + fuzz + redaction audit, and Node 24 `pnpm test` / `pnpm typecheck` / `pnpm eval`.
- **No automatic retries:** the SDK never retries money actions; the tool layer never resubmits. On `UNCERTAIN` or a crash, reconcile with `getStatus` / `lookupOperations` using the original key. A resolved `SUCCESS` from lookup is cached and returned as `recovered: true` rather than resubmitted.
- **Mock API scope:** `src/mock-api.ts` is a transport/idempotency mock for offline tests and evals — not a model of the API's on-chain enforcement. Live security comes from the owner-signed policy, the grant credential and NEAR Intents' confidential execution environment.
- **Dedicated owner account:** use a low-value NEAR account for `AGENT_OWNER_ACCOUNT_ID`; the owner key is the ultimate authority over the agent (policy, grants, freeze).

---

## Next steps (Days 3–8)

- Add screenshot/explorer evidence from the live D1 run (`docs/evidence/`), public README, X post, and a short demo video.
- Add a policy-update script (owner-signed `policy_update`) and an optional allowlisted BSC withdraw demo.
- Expand evals with more adversarial scenarios (daily/weekly/monthly budgets, price staleness, partial failures, transfer allowlist).

## Links

- NEAR Intents Agent API docs: <https://docs.near-intents.org/integration/agent-api>
- Agent API base: <https://api.agentsonintents.com>
- Partner API keys: <https://partners.near-intents.org/>
