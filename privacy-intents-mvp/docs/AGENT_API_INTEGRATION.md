# NEAR Agent API Integration & Policy Mapping

The Python MVP defaults to the deterministic mock adapter. The optional
`AgentApiAdapter` (`src/agent_api_adapter.py`) performs **read-only metadata
requests and dry-run swap quotes** against the real NEAR Intents Agent API. It
never submits a live swap, never funds an account, and never signs anything.
Funded swaps exist only in the separate, explicitly opt-in `LiveExecutor`
(`src/live_execution.py`, disabled by default) described below; `/api/run` and
the Guard pipeline never reach it.

## Endpoints used

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/v1/network` | none | public network status (`preflight()`) |
| GET | `/v1/tokens` | none | public token registry + USD prices (`get_tokens()`, optional reference price) |
| GET | `/v1/whoami` | `X-API-Key` | verify the API key (`whoami()`, `preflight()`) |
| POST | `/v1/agents/{agent_id}/swap` | `X-API-Key` | dry-run swap quote (`get_quotes()`) with `dry: true` and `confidential: true` |

Requirements: `NEAR_INTENTS_AGENT_API_KEY` and `AGENT_ID` in `.env`.
`base_url` defaults to `https://api.agentsonintents.com` and must be a plain
HTTPS origin (HTTP only for localhost fakes). No grant token is required for
dry quotes, and `AGENT_GRANT_TOKEN` is intentionally never read or sent.

## Outbound swap request contract

The adapter builds the body in `build_swap_request()` and refuses to send
anything that does not match the exact key whitelist:

```json
{
  "origin_asset": "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
  "destination_asset": "nep141:bnb.omdep.near",
  "amount": "100000000",
  "confidential": true,
  "dry": true
}
```

- `amount` is an integer string in the origin token's atomic units.
- `confidential` and `dry` are hard-coded `true`; there is no code path that
  sends `false` for either.
- Notes, raw user text, wallet addresses, intent IDs and arbitrary headers are
  never included. `prepare_outbound_intent()` additionally strips notes before
  the intent reaches any adapter (including the mock).
- Headers are limited to `Accept`, `Content-Type` (swap only) and `X-API-Key`
  (authenticated endpoints only). Redirects are refused so the API key cannot
  be forwarded to another origin.

Token asset IDs/decimals are pinned from a public `GET /v1/tokens` snapshot
taken on 2026-12-27 (266 assets): USDC (Base, 6), USDT (BSC, 18), BNB (BSC, 18),
wNEAR (NEAR, 24), ETH (18), BTC (8), SOL (9).

## Read-only dry response handling (fail closed)

A dry quote response is accepted only if it has `dry: true`, `type: "swap"`,
an empty `warnings` list, a `spend` object, a boolean `owner_approval`, valid
positive atomic `quote.amount_out` / `quote.min_amount_out` with
`min_amount_out <= amount_out`, an echoed `amount_in` matching the request (when
present), and a numeric `fee.percent` in `[0, 100]` (or a null/absent fee).
Anything else—non-200, malformed JSON, warnings, unexpected fields/types—raises
`AgentApiError`; the Validator catches it and returns `reject_all` without any
submission.

`submit_intent()` makes **no HTTP call**. It returns a dry-run-only receipt:

```json
{
  "status": "DRY_RUN_ONLY",
  "intent_id": "agent_api_dry_<hash>",
  "quote_id": "dry_<hash>",
  "chain": "agent-api-dry-run",
  "dry_run": true,
  "live": false,
  "mode": "agent_api_dry_run",
  "note": "Dry-run quote preview only — no live swap was submitted and no funds moved."
}
```

Use it from the CLI:

```bash
python3 run_demo.py --agent-api-status              # whoami/network/tokens preflight
python3 run_demo.py --agent-api "Swap 0.1 USDC to BNB privately with 1% slippage"
python3 web.py --agent-api                          # local web UI, dry quotes
```

## Local profiles → real Agent API policy mapping

Local policy-as-code profiles live in `config/policies.json`. The proposed
equivalent server-side Agent API `Policy` objects are documented in
`config/agent_api_policy_mapping.json` and validated by
`src/policy_mapping.py` (`load_mapping()`, `get_agent_api_policy()`). The
mapping is **documentation/tests only**—the MVP never creates, signs or applies
a live policy.

All mapped policies share these fail-closed invariants:

- `actions: ["swap"]` (no transfer/withdraw/limit-order),
- `confidential: true` (confidential balance route; public exits not allowed),
- `destinations: {"mode": "only", "list": []}` (no outbound destination),
- `assets` limited to the verified token registry IDs listed below,
- `limits.per_transaction` covers exactly those assets in atomic integer units,
- `budget.daily_usd` and `timelock_ms` / `owner_approval` mirror the local
  profile's caution level.

| Local profile | Assets | Per-tx cap | Daily budget | Max actions/hour | Owner approval | Timelock |
| --- | --- | --- | --- | --- | --- | --- |
| `strict_paranoid` | USDC, USDT, BNB | $1,000 equivalent each (atomic) | $1,000 | 4 | yes | 60,000 ms |
| `balanced_defi` *(default)* | all 7 verified assets | $1,000 equivalent each (atomic) | $1,000 | 12 | no | 0 |
| `demo_fast` | all 7 verified assets | $10,000 equivalent each (atomic) | $10,000 | 50 | no | 0 |

Per-transaction atomic limits use the same deterministic reference prices as
the mock adapter (`price_assumptions_usd` in the mapping file) only to convert
the USD cap into token units; they are conservative planning values, not live
prices. The mapping validator fails closed on profile drift, missing/duplicate
assets, non-atomic limits, non-swap actions, `confidential: false`, a
non-empty destination list, malformed budgets or negative timelocks (see
`tests/test_policy_mapping.py`).

## Opt-in live confidential swap demo (`LiveExecutor`)

`src/live_execution.py` is the only Python module that can move real funds. It
is off by default and fails closed.

**Enablement (all required):**

| Variable | Purpose |
| --- | --- |
| `MVP_EXECUTION_MODE=live` | Explicit opt-in; any value other than `dry_run_only` / `live` fails startup (exit 2). |
| `MVP_MODE=live` | Live swaps require the Agent API adapter mode (`--agent-api`). |
| `NEAR_INTENTS_AGENT_API_KEY`, `AGENT_ID` | Existing live read-only credentials. |
| `AGENT_GRANT_TOKEN` | Owner-issued grant token (`ngt_…`); backend server env only, never client, logs, responses, DB or audit bundles. |
| Persistent `MVP_AUDIT_DB` | `:memory:` fails readiness (`audit_store_not_persistent`); default Railway volume `/data/trivium.db`. |
| `MVP_LIVE_SWAP_ENABLED` | Kill switch: `0`/`false`/`off`/`no` disables live endpoints while keeping the server up. |
| `MVP_LIVE_MAX_TX_USD` (0.1), `MVP_LIVE_DAILY_BUDGET_USD` (1.0), `MVP_LIVE_MAX_ACTIONS_PER_HOUR` (5), `MVP_LIVE_QUOTE_TTL_SEC` (120) | Optional tightening knobs; malformed or non-positive values fail startup. |

`/readyz` returns 503 when live mode is enabled but misconfigured; `main()`
prints `Live execution FAILED CLOSED: …` (reasons such as
`grant_token_missing`) and exits 2. With live disabled, `/api/live/*` returns
503 `LIVE_NOT_ENABLED` and all dry-run behavior is unchanged.

**Endpoints and contract:**

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/api/live/quote` | Bearer (Next proxy) | Body `{preset_id?}` (single allowlisted preset). Calls upstream dry quote with `X-API-Key` only, never the grant token. |
| POST | `/api/live/execute` | Bearer (Next proxy) | Body `{quote_id, confirm: true, idempotency_key?}`. Requires an unexpired executable quote, explicit confirmation and all local caps. |
| GET | `/api/live/status` | Bearer (Next proxy) | Query `correlation_id` or `idempotency_key`; reads upstream `GET /v1/status?correlation_id=…&wait_ms=2000` with `X-API-Key` only. |

- **Route:** exactly `0.1 USDC (Base) → USDT (BSC)` on the confidential balance
  (`confidential: true`). The outbound live body has exactly four keys
  (`origin_asset`, `destination_asset`, `amount`, `confidential`) — no `dry`,
  no `notes`. Dry quote bodies add only `dry: true`.
- **Caps:** 0.1 USD/tx, $1.00 UTC-day notional, 5 actions/hour (all rows except
  `REFUSED` count, including `UNCERTAIN`), single-flight wallet lock (409
  `wallet_busy` with `Retry-After`), per-IP rate limit (default 6/min).
- **Idempotency:** client key pattern `[A-Za-z0-9._:-]{8,128}` (auto-generated
  `live-<24 hex>` if omitted). A write-ahead `live_actions` row with the
  canonical body SHA-256 commits **before** dispatch. Replaying the same key
  never re-sends the live body: it resolves via
  `GET /v1/agents/{id}/operations?idempotency_key=…` and
  `GET /v1/status?correlation_id=…`. Same key + different body → 409
  `idempotency_conflict`.
- **Outcomes:** 202 `StatusResponse` on upstream accept; 4xx upstream refusal
  marks the row `REFUSED` (releases budget), persists a redacted audit bundle and
  maps the error (409/429 preserved with `Retry-After`; 401/403 mapped to 503
  `live_auth_failed` without surfacing upstream auth detail). 5xx/timeout/lost
  response resolves through operations lookup, otherwise returns 202 with
  `status: "UNCERTAIN"` and `correlation_id: null` — poll by idempotency key,
  never resend with a new key.
- **Sanitized responses:** no API key, grant token, agent id, asset ids, raw
  upstream details or wallet addresses. Responses carry 128-bit audit
  fingerprints (`audit_ref` + 32-hex `audit_sha256`/`audit_entry_hash`), with
  full digests in `GET /api/audit/{ref}`.

**Landing UI:** `web-ui/components/landing/LiveSwap.tsx` shows the badge
(`DRY_RUN_ONLY` default / `LIVE`), caps and remaining budget, dry-quote
warnings, a two-step real-funds confirmation, progress timeline, correlation
id/idempotency key and the persisted audit receipt. Next.js routes
`/api/live/{quote,execute,status}`, `/api/status` and `/api/audit/[ref]` proxy
to the backend with a server-side whitelist of forwarded fields.

## Live verification status

- **Verified live (2026-12-27):** the read-only preflight against
  `https://api.agentsonintents.com` succeeded with the configured partner API
  key — `network: mainnet`, `network_status: operational`, public `/v1/tokens`
  returned 266 assets, and `/v1/whoami` authenticated. No secret values were
  printed or persisted.
- **Live dry quote accepted end-to-end (2026-12-28):** after a 1 USDC(Base)
  deposit, `Swap 0.1 USDC to BNB privately with 1% slippage` returned a clean
  Agent API dry quote (`warnings: []`), was selected by the Validator and
  produced a `DRY_RUN_ONLY` receipt (no live swap). Earlier unfunded requests
  failed closed with the `insufficient_balance` policy warning. The API's
  default `min_amount_out` is ~1% below `amount_out`; without an explicit 1%
  slippage the local default 50 bps cap rejects the quote. Boundary evals
  cover the dry-quote response contract with an in-process fake transport, not
  network.
- On some macOS Python installs, HTTPS fails with
  `CERTIFICATE_VERIFY_FAILED` unless `SSL_CERT_FILE=/etc/ssl/cert.pem` (or an
  equivalent CA bundle) is set. The adapter fails closed rather than disabling
  certificate verification.
- A clean confidential dry quote carries no solver-level privacy score; the
  adapter maps it to 5/5 privacy rating only after all fail-closed checks pass.
- **Live funded swap status:** the grant token has not yet been issued and the
  live `LiveExecutor` swap has not yet been executed; the code path is covered
  by `tests/test_live_execution.py` with a fake transport. Once the agent is
  funded and `AGENT_GRANT_TOKEN` is issued (owner-signed policy tightened to
  the demo caps), a single 0.1 USDC(Base) → USDT(BSC) smoke swap can be enabled
  with the tiny budget and kill switch described above.
- The API is experimental mainnet-only beta with no testnet; never enable live
  mode with a larger budget or broader policy than the capped demo.
