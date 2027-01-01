# Service Level Agreement (SLA) — Trivium Privacy MVP

**Version:** 1.0  
**Effective:** 2027-01-01  
**Scope:** Public demo deployment on Railway (`trivium-production-9d19250e.up.railway.app` frontend, `trivium-api-production-ca7307c2.up.railway.app` backend).

This SLA describes the **honest operational targets** for the current single-instance, volume-backed deployment. It is not a commercial guarantee.

---

## 1. Availability

| Metric | Target | Notes |
|---|---|---|
| Monthly uptime | **≥ 99.5%** | Single Railway service; no multi-AZ redundancy. Excludes scheduled maintenance windows (announced ≥ 24h in advance) and force-majeure. |
| Unplanned outage RTO | **≤ 15 min** | Railway auto-redeploy on crash; SQLite WAL volume reattaches automatically. |
| RPO (audit data) | **≤ 5 min** | SQLite WAL on persistent volume; at most one fsync cycle lost on power loss. |

**Monitoring:** `/healthz` (liveness) and `/readyz` (readiness) are public, unauthenticated, and return 200/503. External uptime checks (e.g., UptimeRobot, Cronitor) should poll both.

---

## 2. Latency (p95)

| Endpoint | p95 target | Conditions |
|---|---|---|
| `POST /api/run` (mock pipeline) | **≤ 5 000 ms** | Deterministic mock adapter; no network. |
| `POST /api/run` (Agent API dry quotes) | **≤ 15 000 ms** | Includes ~3 retries on transient Agent API errors. |
| `POST /api/run` (live LLM enabled) | **≤ 15 000 ms** | `QuotaLLMClient` may add one round-trip; LLM calls are gap-fill only. |
| `POST /api/live/quote` | **≤ 6 000 ms** | Single Agent API `POST /v1/agents/{id}/swap` with `dry: true`. |
| `GET /api/live/status` | **≤ 2 500 ms** | `GET /v1/status?wait_ms=2000` with `X-API-Key` only. |

**Measurement:** server-side `duration_ms` in structured JSON logs (event `http_request`).

---

## 3. Throughput & Rate Limits

| Bucket | Limit | Response on exceed |
|---|---|---|
| Pipeline `/api/run` | 120 req/min/client IP | HTTP 429 + `Retry-After` (seconds) |
| Live `/api/live/*` | 6 req/min/client IP | HTTP 429 + `Retry-After` (seconds) |
| Worker pool | 4 concurrent | HTTP 503 + `Retry-After: 1` |
| Request body | 64 KiB | HTTP 413 |

The live bucket is intentionally tiny: the demo budget is a few swaps per hour.

---

## 4. Audit Persistence

| Property | Value |
|---|---|
| Backend | SQLite 3 (WAL mode) on Railway persistent volume (`/data/trivium.db`) |
| Schema | Append-only `runs` + `live_actions` tables with SHA-256 hash chain |
| Retention | 90 days (configurable via `MVP_AUDIT_RETENTION_DAYS`) |
| Redaction | Every bundle passes `src.telemetry.redact()` **before** write; defense-in-depth |
| Secrets policy | Never stored: no API keys, grant tokens, owner keys, raw notes, wallet addresses |
| Read access | `GET /api/audit/{audit_ref}` (bearer auth) — returns full bundle + integrity flags |
| Write durability | `audit_write: synchronous-before-response` — response is not returned until `COMMIT` |

**Integrity:** each `runs` row carries `prev_hash` (previous row's `entry_hash`) and its own `entry_hash`. A read verifies both the bundle SHA-256 and the entry hash; any tampering is reported as `"integrity": "mismatch"`.

---

## 5. Live Execution (Public Bounded Demo)

Enablement: `MVP_EXECUTION_MODE=live` + `MVP_MODE=live` + persistent `MVP_AUDIT_DB` + `NEAR_INTENTS_AGENT_API_KEY` + `AGENT_ID` + `AGENT_GRANT_TOKEN` (backend env only). Misconfiguration fails startup (exit 2) and `/readyz` (503). All caps are server-side and re-checked under the wallet lock before dispatch.

| Cap | Value | Enforcement |
|---|---|---|
| Enabled routes | **Exactly one**: `0.1 USDC (Base) → USDT (BSC)` on the confidential balance | Hard-coded preset + body whitelist (`origin_asset`, `destination_asset`, `amount`, `confidential`) in `LiveExecutor` |
| Per-transaction notional | **0.1 USDC** (≈ $0.10) | `notional_usd` from dry quote `spend.amount_usd` (missing price → not executable) |
| Daily notional budget | **$1.00** | Sum of `notional_usd` for all non-`REFUSED` `live_actions` rows since UTC midnight (`resets_at` = next UTC midnight) |
| Actions per hour | **5** | Non-`REFUSED` `live_actions` rows created in the rolling last 3600 s |
| Wallet single-flight | **1** at a time | In-memory non-blocking dispatch lock → 409 `wallet_busy` + `Retry-After: 1`; upstream `wallet_busy` also mapped to 409 |
| Kill switch | `MVP_LIVE_SWAP_ENABLED=0` | Instantly disables `/api/live/quote`, `/api/live/execute`, `/api/live/status` (`503 LIVE_NOT_ENABLED`) while `/api/run` stays dry-run |
| Idempotency | Write-ahead `live_actions` row with `Idempotency-Key` + canonical body SHA-256 **before** dispatch | Replay under same key resolves via `.../operations?idempotency_key=` / `/v1/status`; never re-sends. Same key + different body → 409 `idempotency_conflict` |
| Audit | Redacted `live_swap` bundle appended to `runs` after every outcome (submitted / refused / uncertain) | `audit_ref` + 32-hex fingerprints in responses; full digests in `/api/audit/{ref}` |

**Upstream failures:** `wallet_busy`, `insufficient_balance`, `policy_*_exceeded`, `spend_budget_exceeded` → HTTP 409/429 with `code` and `Retry-After` where the Agent API provides it; pre-admission 4xx refusals mark the row `REFUSED` and release budget. `UNCERTAIN` (lost/5xx response) → 202, poll via `/api/live/status` by correlation id or idempotency key; never resend with a new key. 401/403 upstream auth failures are mapped to 503 `live_auth_failed` without exposing upstream detail.

---

## 6. LLM Quota (Production)

| Bucket | Limit |
|---|---|
| Calls per minute | 20 |
| Calls per UTC day | 500 |

Exhaustion is a soft degrade: the planner simply skips the LLM gap-fill and continues deterministically. No request fails because of the LLM quota.

---

## 7. Incident Response

| Severity | Trigger | Response |
|---|---|---|
| **P1 (service down)** | `/readyz` = 503 for > 2 min | Railway auto-redeploy; if persistent, disable live swap (`MVP_LIVE_SWAP_ENABLED=0`) and page owner (manual). |
| **P2 (degraded)** | `/readyz` = 200 but p95 latency > 2× target or audit store degraded | Investigate within 1 hour; may disable live endpoints. |
| **P3 (audit mismatch)** | Any `GET /api/audit/{ref}` returns `"integrity": "mismatch"` | Freeze writes; snapshot DB; investigate within 4 hours. |

**Escalation:** GitHub Issues in `issac-kwan/near-intents-confidential-intents` with label `incident`.

---

## 8. Known Limits (What This Is Not)

- **No HA**: single process, single volume, single Railway region. A zone outage = full outage.
- **No replay after volume loss**: if the Railway volume is destroyed, audit history is gone (RPO ≤ 5 min applies only while volume is healthy).
- **No live price oracle**: quotes use Agent API dry-run prices only; no external price feeds.
- **No per-user custody**: the demo uses a single agent with a single grant; there is no per-visitor wallet or funding flow.
- **No commercial support**: this is a hackathon submission; best-effort only.

---

## 9. Public Status & Verification

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /healthz` | No | Liveness (200 = process alive) |
| `GET /readyz` | No | Readiness (200 = adapter + audit + live all ready) |
| `GET /api/status` | No | Full operational snapshot (modes, uptime, stats, SLA targets, LLM quota) |
| `GET /api/audit/{ref}` | Bearer | Redacted bundle with integrity proof |
| `GET /api/config` | Bearer | Profiles, catalog, live config, SLA targets |

**External monitoring example (cron every 60s):**

```bash
curl -sf https://trivium-api-production-ca7307c2.up.railway.app/readyz | jq -e '.ready == true'
curl -sf https://trivium-api-production-ca7307c2.up.railway.app/api/status | jq '.status == "operational" and .ready == true'
```

---

## 10. Change Log

| Date | Version | Notes |
|---|---|---|
| 2027-01-01 | 1.0 | Initial SLA for hackathon submission |
| 2027-01-01 | 1.1 | LiveExecutor documented: single-flight wallet lock, UTC-day/hourly caps, write-ahead idempotency, audit on every outcome |

---

**Questions?** Open a GitHub Issue or ping @issac-kwan on X.