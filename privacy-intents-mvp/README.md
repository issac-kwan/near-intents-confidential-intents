# 3-Agent Privacy-Aware Intent System & Evaluation Harness

An MVP for the **BNB Privacy Hackathon — NEAR Intents track**: a three-agent
pipeline that turns a natural-language swap request into a privacy-screened,
policy-guarded intent, evaluates solver quotes for fairness and privacy, and
submits the best one — with a deterministic eval harness proving the behavior.

Everything runs out of the box with **zero dependencies and zero API keys**
(mock LLM + mock NEAR Intents adapter). A real OpenAI-compatible LLM and the
real NEAR Intents API can be swapped in via `.env` / one class.

## Quick start

```bash
cd privacy-intents-mvp
python3 run_demo.py            # Python 3.11+ — full step-by-step trace
python3 evals/run_evals.py     # deterministic eval suite → summary + evals/report.json
```

Custom input:

```bash
python3 run_demo.py "Swap 100 USDC to BNB privately"
python3 run_demo.py --json '{"from_token": "USDC", "to_token": "BNB", "amount": "100"}'
python3 run_demo.py --ask      # manually confirm WARN decisions instead of auto-proceeding
```

## Architecture

```
User input (natural language OR JSON payload)
        │
        ▼
┌─────────────────┐   strict Intent JSON          ┌─────────────────┐
│ 1. Planner       │ ───────────────────────────► │ 2. Firewall      │
│ planner.py       │  needs_input on ambiguity    │ firewall.py      │
└─────────────────┘                              └────────┬────────┘
                                                          │ ALLOW / WARN(confirmed)
                                                          ▼
                                                 ┌─────────────────┐   get_quotes()
                                                 │ 3. Validator     │ ───────────────► near_intents_adapter.py
                                                 │ validator.py     │ ◄───────────────  (mock, swappable)
                                                 └────────┬────────┘
                                                          │ best quote only
                                                          ▼
                                                 submit_intent()  →  result
```

- **Planner** (`src/agents/planner.py`) — converts the request into a strict
  Intent (`from_token, to_token, amount, privacy_level, max_slippage_bps,
  deadline_sec, notes`). Missing or ambiguous parameters become `needs_input`
  questions, never guesses. Instruction-like text is treated as data.
- **Firewall** (`src/agents/firewall.py`) — deterministic rules first (exact
  identifying amounts, PII in notes, prompt injection, excessive slippage,
  amount over limit, unsupported tokens), plus an optional live-LLM check.
  Outputs `risk_score` (0–100), `decision` (`ALLOW` / `WARN` / `BLOCK`),
  `reasons`, and an actionable `suggested_fix`. Fails closed on anything
  malformed.
- **Validator** (`src/agents/validator.py`) — runs only on Firewall approval.
  Compares solver quotes (`quote_id, solver, fee_bps, slippage_bps,
  output_amount, privacy_rating`) against the intent's thresholds, rejects
  unfair or low-privacy quotes, selects the best (highest output; lower fee
  breaks ties), explains why in plain language, and submits via the adapter.
- **NEAR Intents adapter** (`src/near_intents_adapter.py`) — the only place the
  API is called. `MockNearIntentsAdapter` is deterministic (seeded by the
  intent); replace it with a real client to go live.

## Eval harness

`python3 evals/run_evals.py` runs 28 deterministic cases (`evals/cases.json`)
across the three agents and prints:

| Agent | Metric |
| --- | --- |
| Planner | Schema Validity Rate (%) · pass rate |
| Firewall | Privacy Leak Detection Recall (%) · Unsafe Request Block Rate (%) · false blocks |
| Validator | Bad Quote Rejection Rate (%) · Best Quote Selection Accuracy (%) |

Case categories: normal requests, ambiguous/missing parameters, privacy
leakage (identifying amounts, PII in notes), prompt injection, unsafe
slippage, over-limit amounts, malformed intents, bad quotes (high fees, poor
privacy, excessive slippage), tie-breaks and no-quote edge cases.

Detailed per-case results are written to `evals/report.json`. The runner exits
non-zero if any case fails, so it works as a regression gate.

## Configuration (all optional)

Copy `.env.example` to `.env` to override:

| Variable | Default | Meaning |
| --- | --- | --- |
| `LLM_API_KEY` | *(empty → mock)* | enables the OpenAI-compatible client |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | any OpenAI-compatible endpoint |
| `LLM_MODEL` | `gpt-4o-mini` | model name |
| `USER_MAX_TRADE_USD` | `1000` | per-transaction amount limit (Firewall) |
| `USER_MAX_SLIPPAGE_BPS` | `300` | user safety cap on slippage (Firewall) |
| `MAX_FEE_BPS` | `100` | max solver fee accepted by the Validator |
| `FIREWALL_WARN_THRESHOLD` | `25` | risk score at which the Firewall warns |
| `FIREWALL_BLOCK_THRESHOLD` | `60` | risk score at which the Firewall blocks |

Without `LLM_API_KEY` the system is fully deterministic: the mock LLM is a
no-op and every agent uses its rule-based path (which *is* the mock
implementation of the LLM's job).

## Project layout

```
privacy-intents-mvp/
├── AGENTS.md                    # repo + runtime guidelines (enforced via src/guidelines.py)
├── run_demo.py                  # CLI demo with full step-by-step trace
├── src/
│   ├── config.py                # .env loading + safe defaults
│   ├── models.py                # strict Intent schema + validation
│   ├── guidelines.py            # behavioral guidelines → LLM system prompts
│   ├── llm_client.py            # OpenAI-compatible wrapper + mock
│   ├── pipeline.py               # orchestration + trace
│   ├── near_intents_adapter.py   # mocked get_quotes() / submit_intent()
│   └── agents/                   # planner.py · firewall.py · validator.py (+ common patterns)
└── evals/
    ├── cases.json               # 28 test cases
    ├── run_evals.py             # metrics + summary + report.json
    └── report.json              # generated detailed results
```

## Swapping in real backends

- **Real LLM:** set `LLM_API_KEY` (+ optionally `OPENAI_BASE_URL`, `LLM_MODEL`).
  The Planner uses it to extract parameters (output still strictly validated);
  the Firewall adds an `llm_review` risk check that fails closed on malformed
  responses. The Validator stays deterministic by design.
- **Real NEAR Intents API:** implement `NearIntentsAdapter` in
  `src/near_intents_adapter.py` (the protocol has exactly two methods) and pass
  it to `ValidatorAgent` / `run_pipeline`.
