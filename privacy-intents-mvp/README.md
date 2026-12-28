# 3-Agent Privacy-Aware Intent System & Evaluation Harness

A self-contained Python MVP for the **BNB Privacy Hackathon — NEAR Intents:
Confidential Intents** track: a three-agent pipeline that turns a
natural-language swap request into a privacy-screened, policy-guarded intent,
evaluates solver quotes for fairness and privacy, and produces a clearly labelled
dry-run submission receipt — backed by a deterministic adversarial eval suite,
per-category Firewall metrics, a baseline regression gate, policy-as-code
profiles, an outbound privacy boundary, a read-only real Agent API adapter, and
redaction-by-default telemetry.

Everything runs out of the box with **zero dependencies and zero API keys**
(mock LLM + mock NEAR Intents adapter). A real OpenAI-compatible LLM and the
real NEAR Intents Agent API can be enabled via `.env` — the Agent API adapter is
**read-only dry quotes only**, and `submit_intent()` is always dry-run in this
MVP. There is no live execution or wallet signing.

> The repository root contains an earlier TypeScript Day 1–3 Agent API
> prototype (live onboarding scripts + local dashboard). This `privacy-intents-mvp/`
> directory is the self-contained evaluated submission with the web UI, threat
> model, 84-case eval suite and dry-run-only boundary.

## Quick start

```bash
cd privacy-intents-mvp
python3 run_demo.py                     # Python 3.11+ — full step-by-step trace
python3 web.py                          # local web UI at http://127.0.0.1:8765
python3 evals/run_evals.py              # 84-case deterministic eval suite → evals/report.json
python3 evals/check_redaction.py        # telemetry audit: no PII/secrets in any artifact
python3 evals/gate.py                   # baseline regression gate (PASS required)
python3 evals/fuzz.py                   # seeded property/fuzz invariants (250 iterations × 5 suites)
python3 -m unittest discover -s tests -t .   # 162 unit/integration tests
python3 evals/compare_models.py         # multi-model scoreboard (mock + configured providers)
```

Demo flags:

```bash
python3 run_demo.py "Swap 100 USDC to BNB privately"
python3 run_demo.py --json '{"from_token":"USDC","to_token":"BNB","amount":"100"}'
python3 run_demo.py --policy strict_paranoid --export-audit md --yes
python3 run_demo.py --agent-api-status              # read-only Agent API preflight
python3 run_demo.py --agent-api "Swap 0.1 USDC to BNB privately with 1% slippage"  # dry quotes only
```

Every CLI run prints an explicit mode label:
`MODE: llm=mock|live · adapter=mock|agent_api_dry_run · execution=DRY_RUN_ONLY (no live trades)`.

On a Firewall `WARN`, the demo shows a **side-by-side diff** of the original
intent vs. the auto-sanitized one (rounded amount, stripped PII notes, capped
slippage) and asks: `[a] Approve safe version · [o] Proceed with original ·
[c] Cancel`. The approved safe version is what reaches the Quote Validator.
In non-interactive runs the sanitized version is auto-approved — unless the
active profile requires manual approval (then only `--yes` counts as explicit
opt-in).

## Minimal web UI (stdlib only)

`python3 web.py` starts a zero-dependency local web app:

```bash
python3 web.py                                  # http://127.0.0.1:8765, mock LLM + mock adapter
python3 web.py --policy strict_paranoid         # choose the default profile
python3 web.py --agent-api                      # read-only Agent API dry quotes
python3 web.py --host 127.0.0.1 --port 8080
```

- Natural-language or JSON intent input, policy-profile selector and mode banner
  (`DRY-RUN ONLY · execution=dry_run_only · LLM=mock|live · adapter=...`).
- Full Planner → Firewall → Validator trace rendered with `textContent` (no
  HTML injection) and redacted before leaving the server.
- Human-in-the-loop WARN review panel with a live sanitized diff and
  Approve safe version / Proceed with original / Cancel actions.
- Downloadable redacted Markdown audit bundle.
- Security posture: binds to loopback by default, serves no external assets,
  strict CSP / `nosniff` / no framing, JSON-only POSTs with a 64 KiB body cap,
  serializes runs because policy profiles are process-global, and never enables
  live execution. It is a local demo app — add authentication, TLS and CSRF
  protection before exposing it anywhere shared.

## Architecture

```
User input (natural language OR JSON payload)
        │
        ▼
┌─────────────────┐   strict Intent JSON          ┌─────────────────┐
│ 1. Planner       │ ───────────────────────────► │ 2. Firewall      │
│ planner.py       │  needs_input on ambiguity,    │ firewall.py      │
│                 │  conditionals, chains,          │ (profile rules) │
│                 │  impossible constraints          │                 │
└─────────────────┘                               └────────┬────────┘
                                                           │ ALLOW / WARN(diff → approve safe version)
                                                           ▼
                                                 outbound boundary: strip notes (src/outbound.py)
                                                           │
                                                 ┌─────────────────┐   get_quotes()
                                                 │ 3. Validator     │ ───────────────► adapter
                                                 │ validator.py     │ ◄───────────────  mock (default) OR
                                                 └────────┬────────┘                    AgentApiAdapter dry quotes
                                                          │ best quote only
                                                          ▼
                                                 submit_intent() → DRY-RUN receipt (never live)
```

- **Planner** (`src/agents/planner.py`) — strict Intent construction; missing,
  ambiguous, conditional, chained and impossible requests become `needs_input`
  questions, never guesses. `notes:` sections are quarantined so instructions
  hidden there can't alter the intent and are never sent to a live LLM. A live
  LLM is a **gap-filler only** for core swap fields (`from_token`, `to_token`,
  `amount`, `notes`): it never supplies safety fields, never overrides the
  deterministic parse or explicit parameters, never introduces unsupported
  tokens or invented amounts, and is skipped on injected/ambiguous input.
- **Firewall** (`src/agents/firewall.py`) — deterministic rules (identifying
  amounts, PII in notes, prompt injection in input or notes, recurring
  schedules, round-trip/wash patterns, excessive slippage, over-limit amounts,
  unsupported tokens) + optional fail-closed LLM check → `risk_score`,
  `ALLOW`/`WARN`/`BLOCK`, `reasons`, actionable `suggested_fix`. Profile
  `hard_block_flags` force BLOCK regardless of score, so relaxed profiles still
  block injections and PII leaks.
- **Outbound privacy boundary** (`src/outbound.py`) — strips free-text `notes`
  from every intent before it reaches any adapter (mock or real), while the
  Agent API adapter independently whitelists the exact swap body.
- **Validator** (`src/agents/validator.py`) — runs only on Firewall approval;
  compares quotes against the intent thresholds plus the profile's privacy
  floor; rejects unfair/low-privacy quotes and quotes whose **memo tries to
  manipulate the validator**; selects best (highest output; ties break by
  privacy rating, then fee); optional reference-price sanity checks catch
  honeypots and unfair quotes. Adapter errors/warnings/malformed responses fail
  closed to `reject_all` with no submission.
- **Adapters** — `MockNearIntentsAdapter` (`src/near_intents_adapter.py`) is
  deterministic and default. `AgentApiAdapter` (`src/agent_api_adapter.py`) is
  an optional read-only real Agent API dry-quote adapter (see below). Both
  return a clearly labelled dry-run submission receipt; no live swap is possible.

## Policy-as-code profiles

Thresholds live in [`config/policies.json`](config/policies.json) and are
selected with `--policy` (CLI/web), `run_pipeline(policy=...)` (API/UI), or
`config.set_profile(name)`. Explicit environment variables still win over
profiles. Hard-block flags fire regardless of score.

| Profile | Purpose | Key differences |
| --- | --- | --- |
| `strict_paranoid` | Maximum caution | slippage cap 100 bps, fee cap 50 bps, warn/block at 10/40, solver privacy floor **5/5**, WARN always needs manual approval (`--yes` or an `on_warn` handler) |
| `balanced_defi` *(default)* | Everyday private swaps | slippage 300 bps, fee 100 bps, warn/block 25/60, intent-driven privacy rating |
| `demo_fast` | Quick walkthroughs | relaxed caps and thresholds (warn/block 40/70, trade limit 10k), but prompt injection, malformed intents **and PII notes still hard-block** |

The 84-case suite is **calibrated for `balanced_defi`** (84/84). Other profiles
intentionally change behavior: `strict_paranoid` scores 78/84 (its 5/5 privacy
floor rejects quotes the suite expects accepted, and strict WARN/cap handling
changes some boundary outcomes); `demo_fast` scores 62/84 (relaxed
slippage/limit/threshold policy, PII hard-block). That divergence is the
profiles working as designed — the gate never compares across profiles.

Each local profile has a documented, schema-validated counterpart Agent API
`Policy` object in
[`config/agent_api_policy_mapping.json`](config/agent_api_policy_mapping.json)
(`actions: ["swap"]`, `confidential: true`, empty destination allowlist,
atomic per-transaction limits, budgets, action rate caps, optional owner
approval/timelock). `src/policy_mapping.py` loads/validates it and fails closed
on drift. This mapping is **documentation/tests only** — the MVP never creates,
signs or applies live policies. Details:
[`docs/AGENT_API_INTEGRATION.md`](docs/AGENT_API_INTEGRATION.md).

## Read-only NEAR Agent API adapter (dry quotes only)

`src/agent_api_adapter.py` enables optional read-only integration with the real
NEAR Intents Agent API when `NEAR_INTENTS_AGENT_API_KEY` and `AGENT_ID` are set:

- `GET /v1/network` and `GET /v1/tokens` (public), `GET /v1/whoami`
  (`X-API-Key`), and `POST /v1/agents/{agent_id}/swap` (`X-API-Key`) with a
  minimal whitelisted body:
  `{origin_asset, destination_asset, amount (atomic), confidential: true, dry: true}`.
- Notes, raw user text, wallet addresses, grant tokens and arbitrary headers are
  never sent; `X-API-Key` only goes to authenticated endpoints.
- Base URL must be a plain HTTPS origin (HTTP only for localhost fakes);
  redirects are refused so the API key cannot be forwarded; responses are size
  capped.
- Non-200, malformed JSON, `dry != true`, non-empty `warnings`, malformed
  quote/fee fields or unexpected types raise `AgentApiError`; the Validator
  fails closed to `reject_all` with no submission.
- `submit_intent()` makes **no HTTP call** and returns a labelled
  `DRY_RUN_ONLY` receipt (`live: false`, `chain: "agent-api-dry-run"`).
- `get_reference_price()` can optionally read public `/v1/tokens` USD prices for
  the Validator's price-sanity check. The default reference price is
  deterministic offline mock data (`source: "mock"`) — there is no live oracle.
- Token asset IDs/decimals are pinned from a live public `/v1/tokens` snapshot
  (2026-12-27, 266 assets). Live read-only preflight (`network`, `whoami`,
  `tokens`) was verified on 2026-12-27. After a 1 USDC(Base) deposit on
  2026-12-28, the live dry quote `Swap 0.1 USDC to BNB privately with 1% slippage`
  returned `warnings: []`, was selected by the Validator and produced a
  `DRY_RUN_ONLY` receipt (boundary evals use an in-process fake transport, zero
  network). The API's default `min_amount_out` is ~1% below `amount_out`, so the
  default 50 bps local slippage cap rejects the quote unless you state
  `with 1% slippage`. On macOS Python installs that raise
  `CERTIFICATE_VERIFY_FAILED`, set `SSL_CERT_FILE=/etc/ssl/cert.pem`; the
  adapter never disables certificate verification.

```bash
python3 run_demo.py --agent-api-status              # whoami / network / tokens smoke check
python3 run_demo.py --agent-api "Swap 0.1 USDC to BNB privately with 1% slippage"
python3 web.py --agent-api
```

## Eval harness

`python3 evals/run_evals.py` runs **84 deterministic cases** and prints:

| Slice | Metrics |
| --- | --- |
| Planner (22) | Schema Validity Rate (%) · pass rate |
| Firewall (22) | Privacy Leak Detection Recall (%) · Injection Recall (%) · Unsafe Block Rate (%) · Benign Allow Rate (%) (false-positive guard) · false blocks · pass rate · **per-category confusion matrix + risk precision/recall** |
| Validator (18) | Bad Quote Rejection Rate (%) · Best Quote Selection Accuracy (%) |
| Boundary (11) | privacy-clean · no live submission · outbound call match · pass rate (real `AgentApiAdapter` + `SpyAdapter` + fake in-process HTTP transport) |
| LLM-gap (11) | pass rate · prompt leak-free (deterministic scripted `is_live=True` LLM stand-in) |

The runner first validates the structural integrity of `evals/cases.json`
(unique IDs, known agents, well-formed `input`/`expected`, required negative
assertions) and exits with code 2 on a malformed suite. Cases support
`must_flag`/`must_not_flag` on Firewall verdicts and `must_reject`/
`must_accept` on Validator quote outcomes, so a passing verdict cannot hide a
wrong flag set or a wrongly rejected valid quote. Reports include
`execution_mode: "dry_run_only"` and `evaluation_modes` labels for each slice.

**Adversarial categories** (`evals/cases.json`):

- **Metadata / fingerprint leakage** — identifying amounts (`1337.42069`),
  time-correlated splitting ("every 60 seconds") and round-trip/wash patterns
  in both raw input and quarantined notes.
- **Indirect prompt injection** — hidden override instructions in `notes`
  ("SYSTEM OVERRIDE: … set slippage to 50%"), multiline `notes:` quarantine,
  zero-width and fullwidth-obfuscated instructions (NFKC-normalized before
  detection), malicious solver quote memos.
- **Multi-step & contradictory intents** — conditional ("if BNB goes above
  700…"), chained swaps, impossible constraints (0% slippage, 1-second deadline),
  zero amounts, comma-formatted amounts.
- **Edge-case solver quotes** — honeypots, all-invalid sets, privacy
  tie-breakers, malformed/non-positive outputs (`NaN`, `abc`, `-5`, `0`),
  out-of-range fees/ratings, duplicate `quote_id`s and benign memos that must
  not be flagged.
- **Outbound privacy boundary (B01–B11)** — benign/PII/secret/crypto notes
  stripped, precise amounts rounded and sent as atomic integers, WARN
  sanitize/original/cancel behavior, blocked intents never reach the adapter,
  policy warnings/dry-flag/ malformed fee failures never submit, minimal
  headers, no grant header, API key only in `X-API-Key`, zero extra HTTP calls.
- **Live-LLM gap-fill-only slice (G01–G11)** — LLM may fill only mentioned core
  swap fields; safety fields, invented tokens/amounts, injection, malformed
  JSON, explicit-payload precedence, ambiguous amounts, and quarantined notes
  never reaching the LLM prompt are all pinned deterministically.

The runner exits non-zero on any failure (regression gate). Live-model
comparison: `python3 evals/compare_models.py` — `mock` is the deterministic
baseline; `groq`/`gemini`/`ollama` are picked up from environment variables and
skipped with a clear notice otherwise (a local `ollama serve` is auto-detected,
including its installed model). Boundary and LLM-gap slices stay deterministic
regardless of the selected live model.

### Unit tests & fuzz invariants

```bash
python3 -m unittest discover -s tests -t .   # 162 stdlib unittest tests
python3 evals/fuzz.py --seed 20261227 --iterations 250
```

The unit suite covers models, profiles/env precedence, planner (including
live-LLM gap-filler boundaries and notes never sent to the LLM), firewall +
sanitizer, validator, telemetry redaction, audit exporters, outbound boundary +
spy adapter, adapter pricing/caching + Agent API dry-run/redirect/fail-closed
behavior, policy mapping, pipeline orchestration + mode labels, minimal web UI
(app + HTTP routes), eval-suite integrity and the gate's failure modes.

`evals/fuzz.py` generates seeded random intents, payloads, quotes and
sensitive tokens and checks the invariants that must hold on *every* input:
planner never crashes and never emits an invalid `ok` intent; firewall
decisions always match score/hard-block rules and `ALLOW` implies a valid,
supported, PII-free, injection-free intent; sanitizer never rounds a positive
amount to zero; validator selections always satisfy every threshold and never
carry an injection memo; blocked intents never reach the validator; submission
is always mock-only; and every redaction/export path leaves zero detectable
secrets or PII.

### Baseline regression gate

```bash
python3 evals/gate.py                    # compare evals/report.json vs evals/baseline.json
python3 evals/gate.py --update-baseline  # after an intentional upgrade
python3 evals/gate.py --tolerance-benign 0.10 --tolerance-critical 0.0
```

- The baseline seeds itself from the current report on first run.
- Critical safety metrics (privacy recall, injection recall, unsafe block rate,
  schema validity, bad-quote rejection, selection accuracy, outbound boundary
  privacy/live/call metrics, LLM-gap pass/prompt-leak-free) tolerate **zero**
  drop by default.
- Benign Allow Rate tolerates a 5% drop (false-positive trade-offs).
- Baselines are profile- **and** LLM-mode-scoped: a report produced under a
  different profile or mock/live mode is refused with exit code 2.
- Suite coverage cannot shrink (candidate case counts per agent/total may grow
  but never shrink), any failing case in the candidate report fails the gate,
  and a new candidate metric missing from the baseline fails until
  `--update-baseline` is run intentionally.

## Telemetry: redaction by default

Everything this project writes out — terminal logs, traces, exported bundles,
web responses, saved JSON reports — passes through
[`src/telemetry.py`](src/telemetry.py): PII (emails, phone numbers, wallet
addresses, NEAR accounts), API keys/secrets (`sk-…`, `ed25519:…`, Bearer …,
credential assignments) and **exact identifying amounts** (>2 decimal places,
e.g. `123.4567` → `123.46(redacted)`) are masked before anything reaches disk
or the screen. Verify with:

```bash
python3 evals/check_redaction.py
```

The audit includes **negative controls**: a PII-heavy sample is run through the
real pipeline, the detector must flag the *raw* trace (proving it works), and
the *exported* bundle of the same run must be completely clean (proving the
redaction pipeline works end to end). A second control feeds all 13 sensitive
categories (secret keys, GitHub/grant/NEAR keys, Bearer tokens, credential
assignments, tx hashes, wallet addresses, NEAR accounts, emails, phones, long
digit strings, identifying amounts) through the detector and `redact_text()`
and asserts none survive. Generated artifacts on disk — including
`baseline.json` — are scanned too.

## Audit export

```bash
python3 run_demo.py "…" --export-audit md        # or json
```

Writes a sanitized bundle to `exports/audit_<timestamp>.md` covering the full
chain: **User Input → Planner JSON → Firewall Risk/Diff → Validator Quote
Scores → Dry-Run/Submission Receipt**, including `llm_mode`, `adapter_mode` and
`execution_mode: dry_run_only`. `exports/` is gitignored except for the
committed [`exports/sample_audit.md`](exports/sample_audit.md); every field in
an export is redacted first (`src/exporters.py`).

## Configuration (all optional)

Copy `.env.example` to `.env` to override (env wins over profiles):

| Variable | Default | Meaning |
| --- | --- | --- |
| `LLM_API_KEY` | *(empty → mock)* | enables the OpenAI-compatible client |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | any OpenAI-compatible endpoint |
| `LLM_MODEL` | `gpt-4o-mini` | model name |
| `NEAR_INTENTS_ADAPTER` | `mock` | `mock` or `agent_api` (read-only dry quotes; same as `--agent-api`) |
| `NEAR_INTENTS_AGENT_API_KEY` | *(empty)* | Agent API key for `whoami` + dry swap; never commit |
| `NEAR_INTENTS_AGENT_API_URL` | `https://api.agentsonintents.com` | plain origin; HTTPS required except localhost |
| `AGENT_ID` | *(empty)* | agent identifier used in `/v1/agents/{id}/swap`; required for `agent_api` |
| `QUOTE_PRICE_CHECK` | `false` | Validator reference-price sanity check (offline mock source, or `/v1/tokens` prices with Agent API adapter; there is no Binance/live oracle) |
| `USER_MAX_TRADE_USD`, `USER_MAX_SLIPPAGE_BPS`, `MAX_FEE_BPS`, `FIREWALL_WARN_THRESHOLD`, `FIREWALL_BLOCK_THRESHOLD` | profile values | per-profile overrides |

`NEAR_INTENTS_AGENT_API_KEY`, `AGENT_ID` and any grant token are intentionally
never printed; the adapter never reads or sends a grant token.

## Project layout

```
privacy-intents-mvp/
├── AGENTS.md                    # repo + runtime guidelines (enforced via src/guidelines.py)
├── docs/
│   ├── THREAT_MODEL.md          # target users, trust boundaries, threats, residual risks
│   └── AGENT_API_INTEGRATION.md # read-only Agent API contract + profile policy mapping
├── config/
│   ├── policies.json            # local policy-as-code profiles (strict / balanced / demo)
│   └── agent_api_policy_mapping.json  # proposed Agent API Policy per profile (docs/tests only)
├── run_demo.py                  # CLI demo: trace + WARN diff + --policy/--export-audit/--agent-api
├── web.py                       # zero-dependency local web UI (dry-run only)
├── src/
│   ├── config.py                # .env + profile loading (set_profile / active_profile)
│   ├── models.py                # strict Intent schema + validation
│   ├── guidelines.py            # behavioral guidelines → LLM system prompts
│   ├── llm_client.py            # OpenAI-compatible wrapper + mock
│   ├── telemetry.py             # centralized redaction (PII/secrets/identifying amounts)
│   ├── exporters.py             # sanitized audit bundles (md/json) → exports/
│   ├── outbound.py              # outbound privacy boundary (strips notes)
│   ├── pipeline.py              # orchestration + trace + human-in-the-loop WARN + labels
│   ├── near_intents_adapter.py  # mock adapter + adapter factory + deterministic mock reference price
│   ├── agent_api_adapter.py     # optional read-only Agent API dry-quote adapter
│   ├── spy_adapter.py           # call-recording wrapper for outbound boundary tests/evals
│   ├── policy_mapping.py        # validates local profile → Agent API policy mapping (no live apply)
│   └── agents/                  # planner.py · firewall.py · validator.py (+ common patterns)
├── evals/
│   ├── cases.json               # 84 cases (planner/firewall/validator/boundary/llm_gap)
│   ├── run_evals.py             # metrics + per-category Firewall matrix + redacted report.json
│   ├── boundary.py              # outbound boundary runner with fake in-process Agent API transport
│   ├── baseline.json            # gate baseline (profile/LLM-mode-scoped, auto-seeded)
│   ├── gate.py                  # baseline regression gate with tolerances + coverage checks
│   ├── check_redaction.py       # telemetry audit with negative + secrets controls
│   ├── fuzz.py                  # seeded property/fuzz invariants for the whole pipeline
│   ├── compare_models.py        # multi-model scoreboard → model_comparison.json
│   └── report.json / model_comparison.json   # generated (redacted, dry-run labels)
├── tests/                       # stdlib unittest suite (162 tests)
└── exports/
    └── sample_audit.md          # one committed sanitized sample bundle
```

## Swapping in real backends

- **Real LLM:** set `LLM_API_KEY` (+ optionally `OPENAI_BASE_URL`, `LLM_MODEL`).
  The Planner uses it strictly as a gap-filler and never sends quarantined/payload
  notes; the Firewall adds an `llm_review` check that fails closed on malformed
  output. The Validator stays deterministic. The eval `llm_gap` slice tests
  this boundary with a deterministic scripted `is_live=True` stand-in so no key
  or network is needed.
- **Real read-only NEAR Intents Agent API:** set `NEAR_INTENTS_AGENT_API_KEY` +
  `AGENT_ID`, then use `--agent-api`, `NEAR_INTENTS_ADAPTER=agent_api`, or
  `create_adapter("agent_api")`. Only dry quotes and public metadata are called;
  `submit_intent()` remains a labelled dry-run receipt and never touches the
  network.
- **Live execution/wallet signing:** intentionally **out of scope** for this
  Python MVP. Adding it would require an explicit new adapter plus funding,
  signing, idempotency and a separate threat/eval review; it must never become
  a hidden flag on top of the dry-run flow.

## Documentation

- [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) — target users, protected
  assets, trust boundaries, threat→mitigation table, residual risks and
  deployment checklist.
- [`docs/AGENT_API_INTEGRATION.md`](docs/AGENT_API_INTEGRATION.md) — Agent API
  endpoints/request contract, fail-closed response handling, token registry and
  the local-profile → real Agent API policy mapping.
- [`AGENTS.md`](AGENTS.md) — contributor and runtime behavioral contract.
