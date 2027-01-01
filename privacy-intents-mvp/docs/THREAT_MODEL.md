# Threat Model & Target Users

This document describes who the **3-Agent Privacy-Aware Intent System** is for,
what it protects, where trust boundaries sit, and which threats are mitigated
today versus explicitly out of scope. It reflects the Python MVP in this
directory, not the separate TypeScript Day 1–3 prototype at the repository
root.

## Target users

- **Privacy-conscious DeFi users** swapping between BNB Chain / Base / NEAR
  assets who do not want free-text notes, wallet addresses, emails or
  identifying exact amounts to leave their machine.
- **Small treasury / operator teams** that want a policy-as-code guardrail
  between a natural-language request and an Intents quote flow, with a review
  step before any WARN-level risk proceeds.
- **Hackathon judges / reviewers** who need a reproducible, zero-key,
  deterministic demo plus visible fail-closed behavior and an eval regression
  gate.

### Non-goals (today)

- Custody of funds or seed phrase handling in the browser, the Guard pipeline
  or the Agent API adapter. `/api/run` and `submit_intent()` are **dry-run
  only** (`execution_mode = "dry_run_only"`). Real funds can move only through
  the separate, explicitly opt-in `LiveExecutor` (`MVP_EXECUTION_MODE=live`)
  for one allowlisted preset, with a server-held grant token, tiny server-side
  caps, a single-flight wallet lock, write-ahead idempotency journal, audit and
  a kill switch. It is disabled by default and fails closed when misconfigured.
- On-chain anonymity guarantees. The system reduces what your own tooling sends
  out; it does not make a public-chain transaction unlinkable by itself.
- KYC/AML compliance workflows or production multi-user authentication.
- A production hardened public web deployment. The local web UI binds to
  loopback and is single-process; the hosted Railway demo runs behind its
  platform TLS with bearer auth on private endpoints. Add CSRF protection
  before exposing the backend beyond the trusted Next.js proxy.

## Protected assets

| Asset | Examples | Where it may live |
| --- | --- | --- |
| Free-text notes / PII | emails, phone numbers, wallet addresses, secrets | user input, Planner output, audit trace (redacted) |
| Identifying amounts | over-precise swap amounts (`123.4567`) | user input, intent, audit trace (redacted) |
| Secrets / credentials | LLM API key, `NEAR_INTENTS_AGENT_API_KEY`, grant tokens | `.env` (gitignored), request headers only |
| Intent & policy metadata | swap pair, amount, slippage cap, privacy profile | local trace, eval report, audit bundle |
| Local artifacts | `evals/report.json`, `evals/baseline.json`, exports | local filesystem; redacted before writing |
| Downstream API state | quotes, dry-run warnings, policy limits | Agent API responses, never trusted blindly |

## Trust boundaries and data flow

```
User browser / CLI
  │  untrusted natural language or JSON intent
  ▼
Planner ──(optional live LLM: main_text only; notes quarantined)──► LLM provider
  │  strict Intent JSON
  ▼
Firewall (policy-as-code, deterministic + optional fail-closed LLM check)
  │  ALLOW / WARN (human diff approve/original/cancel) / BLOCK
  ▼
Outbound boundary (src/outbound.py: strip notes/free text)
  │  validated Intent with notes=""
  ▼
Validator
  ├──► Adapter (mock OR read-only Agent API dry quote)
  │       body whitelist: origin/destination asset, atomic amount,
  │       confidential=true, dry=true — nothing else
  │       X-API-Key only on authenticated endpoints; no grant token
  └──► Dry-run receipt only (never a live submission)

Separate opt-in live demo path (not reachable from the Guard pipeline):

Browser ──► Next.js proxy ──► POST /api/live/{quote,execute}, GET /api/live/status
  │  never sees API key, grant token, agent id or asset ids
  ▼
LiveExecutor (MVP_EXECUTION_MODE=live, kill switch MVP_LIVE_SWAP_ENABLED=0)
  ├──► Dry quote: POST /v1/agents/{id}/swap   (dry=true, X-API-Key only)
  └──► Live swap: POST /v1/agents/{id}/swap   (4-key body, X-API-Key +
       X-Grant-Token + Idempotency-Key) after write-ahead live_actions row;
       ～4xx refusal → REFUSED + audit; 5xx/lost response → UNCERTAIN and
       resolve via GET /v1/agents/{id}/operations?idempotency_key=... /
       GET /v1/status?correlation_id=... (never a blind resend)
```

Trust boundaries:

1. **User input → Planner/Firewall.** Treated as untrusted data. Instruction-like
   text is data, `notes:` sections are quarantined from parameter parsing, and
   the Planner asks for missing/ambiguous/conditional/chained details rather
   than guessing.
2. **Planner → optional LLM.** Only core swap parameter extraction; safety
   fields (`privacy_level`, `max_slippage_bps`, `deadline_sec`) are never
   accepted from the LLM. Quarantined notes and JSON payload notes are not sent
   to the LLM. Injected or ambiguous input skips the LLM call entirely.
3. **Pipeline → outbound adapter.** Free-text notes never cross this boundary,
   and each adapter has its own request whitelist.
4. **Adapter → Agent API / mock.** HTTPS only (HTTP allowed only for localhost
   fakes), base URL restricted to a plain origin, redirects refused so
   `X-API-Key` cannot be forwarded cross-origin, response size capped,
   non-200/malformed/warning responses fail closed.
5. **Pipeline → filesystem/terminal/UI.** All terminal output, eval reports,
   model comparisons, audit exports and web responses pass through
   `src/telemetry.py` redaction. The web UI renders server data with
   `textContent` only and serves a strict CSP.

## Threats and mitigations

| Threat | Mitigation | Evidence / tests |
| --- | --- | --- |
| PII, secrets or notes leaking to the adapter or third parties | `prepare_outbound_intent()` strips `notes`; Agent API body key whitelist; boundary eval inspects wire body/headers/spy calls with forbidden-substring checks | `evals/cases.json` B01–B06, `evals/boundary.py`, `tests/test_outbound_boundary.py`, `tests/test_agent_api_adapter.py` |
| Prompt injection in input/notes or solver memo | Deterministic injection detection (NFKC/zero-width normalized), notes quarantine, hard-block flags, memo rejection in Validator | Firewall/Validator eval cases, `tests/test_firewall.py`, `tests/test_validator.py` |
| Identifying exact amounts / metadata fingerprints | Firewall flags amount precision + recurring/round-trip metadata; sanitizer rounds to profile decimals; boundary cases assert atomic rounded amount and no raw precise string on the wire | F-cases, B03/B04 |
| Over-paying / malicious quotes / honeypots | Validator thresholds, privacy floor, reference-price sanity check (optional), tie-breaking, fail-closed parsing, `reject_all` never submits | `tests/test_validator.py`, V01–V18 |
| Malformed or refusing Agent API responses | `AgentApiAdapter` raises `AgentApiError`; Validator catches and rejects all quotes; no submission | `tests/test_agent_api_adapter.py`, B09–B11 |
| Secret leakage in logs, errors, reports, exports | Central redaction + 13-category negative control; generic adapter error messages; API key only in `X-API-Key`; grant token only in the live-path header, never in responses/logs/audit/DB | `evals/check_redaction.py`, `tests/test_telemetry.py`, `tests/test_live_execution.py` |
| Redirect exfiltration of `X-API-Key` | Custom opener refuses all redirects; `UrllibTransport` returns non-200 and adapter fails closed | `tests/test_outbound_boundary.py::RedirectSafetyTests` |
| Unsafe live execution | Mock adapter default; `/api/run` and `submit_intent()` never submit live; live swaps only through the separate opt-in `LiveExecutor` with one hard-coded preset, server-held grant, per-tx/daily/hourly caps, single-flight wallet lock, kill switch and fail-closed readiness | `tests/test_adapter.py`, `tests/test_agent_api_adapter.py`, `tests/test_pipeline.py`, `tests/test_live_execution.py` |
| Double-spend / blind replay after lost live response | Write-ahead `live_actions` row with canonical body hash + `Idempotency-Key` commits before dispatch; replay never re-sends, resolves via `operations?idempotency_key=` / `/v1/status`; lost responses become `UNCERTAIN` (HTTP 202) and are never retried with a new key | `tests/test_live_execution.py`, `tests/test_audit_store.py` |
| Live budget/rate abuse by a public visitor | Server-side notional caps (0.1 USD/tx, $1 UTC-day, 5 actions/hour, REFUSED rows release budget), single-flight wallet lock, per-IP live rate limit (6/min), prompt-free browser whitelist and env kill switch | `tests/test_live_execution.py`, `tests/test_web.py` |
| Policy/profile drift | Policy-as-code profiles in `config/policies.json`; eval gate is profile- and LLM-mode-scoped; documented Agent API policy mapping validated for schema/profile parity | `evals/gate.py`, `tests/test_config.py`, `tests/test_policy_mapping.py` |
| Determinism / eval gaming regression | Structural suite validation, must_flag/must_not_flag/must_reject/must_accept assertions, seeded fuzz invariants, baseline counts cannot shrink | `evals/run_evals.py`, `evals/fuzz.py`, `tests/test_eval_integrity.py`, `tests/test_gate.py` |

## Residual risks and limitations

- **Redaction is best-effort pattern matching, not a formal DLP system.** New
  secret formats or unusual PII can slip through; keep `.env` local and review
  artifacts before sharing.
- **Live LLM mode sends the user's main request text to the configured LLM
  provider** (never quarantined notes or payload notes). Use mock mode or a
  local model for sensitive experiments.
- **Mock quotes and mock reference prices are deterministic demo data, not
  market data.** The Agent API adapter's dry quote is read-only and its clean
  confidential route maps to a 5/5 privacy rating because no solver-level
  privacy score exists in the dry response; it is not an independent audit of
  solver privacy.
- **The Agent API is experimental mainnet-only beta.** Read-only preflight
  (`network`/`whoami`/`tokens`) was verified live on 2026-12-27, and on
  2026-12-28 after a 1 USDC(Base) deposit a live 0.1 USDC → BNB dry quote
  (explicit 1% slippage) was accepted and produced a `DRY_RUN_ONLY` receipt.
  Funded live swaps are available only through the opt-in public demo executor
  (`MVP_EXECUTION_MODE=live`) and remain off until the operator funds the agent,
  issues the grant token and enables the environment variables. The demo budget
  is intentionally tiny (≈10 swaps/day at 0.1 USDC each); treat a funded grant
  as a public faucet and monitor `/api/status`, `live_actions` and the audit log.
- **The public live demo is single-agent and capped.** The grant token lives
  only in the backend server environment; the single-flight lock is in-process
  per backend replica, so do not scale the backend horizontally without a shared
  wallet lock. Upstream wallet/policy checks remain the final authority.
- **The local web UI is single-process.** Global policy selection is serialized
  by an in-process lock; it is not a multi-tenant server. Do not bind it to a
  public interface without authentication, TLS and CSRF protection.
- **Profile mapping is documentation-only.** `config/agent_api_policy_mapping.json`
  proposes equivalent server-side Agent API policy objects, but the MVP never
  creates, signs or applies live policies.

## Deployment checklist

- Keep `.env` gitignored; never commit API keys or owner keys.
- Run with the default mock adapter unless you explicitly need read-only Agent
  API dry quotes (`--agent-api` / `NEAR_INTENTS_ADAPTER=agent_api`).
- Live swaps are opt-in only: set `MVP_EXECUTION_MODE=live` together with
  `MVP_MODE=live`, persistent `MVP_AUDIT_DB`, `NEAR_INTENTS_AGENT_API_KEY`,
  `AGENT_ID` and `AGENT_GRANT_TOKEN`. Keep `MVP_LIVE_SWAP_ENABLED=0` as the
  emergency kill switch. Never enable live mode with an in-memory audit DB.
- Keep `MVP_WEB_AUTH_TOKEN` set on the Railway backend so `/api/config`,
  `/api/audit/*`, `/api/live/*` (except public `/api/status`) require the
  server-side Next.js proxy; the browser never receives the bearer token.
- Run the verification suite before sharing artifacts: unit tests, eval suite,
  redaction audit, baseline gate and fuzz invariants (see README quick start).
- Do not expose `web.py` publicly without an authenticating proxy and TLS.
- Treat audit bundles as redacted snapshots, not as anonymous data; inspect
  them before posting publicly.
