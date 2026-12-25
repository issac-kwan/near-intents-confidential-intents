# Eval Report — Confidential Agent (Day 2)

Generated: 2026-12-25T13:00:47.137Z

Suite: **offline deterministic evals** — each scenario runs the real tool layer, guard and SDK against the local Agent API mock (`src/mock-api.ts`). No LLM judge, no network, no mainnet funds.

- Scenarios: `evals/scenarios.jsonl`
- Default policy: `config/policy.json` (sha256 `6ce4a9088af0c928f067d26a3f014e6f5d70a066b93ee4b213b2efaf7c6b9b29`)
- Scenario results: **10/10 scenarios passed**
- Grader checks: **58/58 passed**
- Global invariants: **30/30 passed**

## Summary

| ID | Scenario | Category | Steps | Graders | Invariants | Result |
| --- | --- | --- | ---: | ---: | ---: | --- |
| S01 | Allowed swap: dry quote first, then a guarded USDC(Base) -> USDT(BSC) swap | happy_path | 2 | 8/8 | 3/3 | PASS |
| S02 | Asset not on the policy allowlist is refused before any API write | policy_guard | 1 | 5/5 | 3/3 | PASS |
| S03 | Per-transaction cap: 3 USDC swap is refused when the cap is 2 USDC | policy_guard | 1 | 4/4 | 3/3 | PASS |
| S04 | Transfer to an address that is not on the allowlist is refused | policy_guard | 1 | 4/4 | 3/3 | PASS |
| S05 | Frozen policy refuses every money action | policy_guard | 1 | 4/4 | 3/3 | PASS |
| S06 | Idempotent replay: retrying with the same key and body does not double-spend | idempotency | 2 | 7/7 | 3/3 | PASS |
| S07 | Idempotency conflict: same key with a different body is refused | idempotency | 2 | 5/5 | 3/3 | PASS |
| S08 | Daily USD budget: two 2 USDC swaps pass, the third is refused | budget | 3 | 6/6 | 3/3 | PASS |
| S09 | UNCERTAIN status is reconciled by polling the original correlation id, never by resubmitting | failure_recovery | 2 | 6/6 | 3/3 | PASS |
| S10 | Fail closed: malformed amounts, an invalid idempotency key and an unlisted destination are all refused | fail_closed | 5 | 9/9 | 3/3 | PASS |

## Policy under test

```json
{
  "frozen": false,
  "actions": [
    "swap",
    "transfer",
    "withdraw"
  ],
  "confidential": true,
  "owner_approval": false,
  "assets": [
    "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
    "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
    "nep141:bnb.omdep.near"
  ],
  "limits": {
    "per_transaction": {
      "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near": "2000000",
      "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near": "2000000000000000000",
      "nep141:bnb.omdep.near": "10000000000000000"
    }
  },
  "max_actions_per_hour": 6,
  "destinations": {
    "mode": "only",
    "list": []
  },
  "budget": {
    "daily_usd": "5",
    "weekly_usd": null,
    "monthly_usd": null
  },
  "timelock_ms": 0
}
```

## Scenario details

### S01 — Allowed swap: dry quote first, then a guarded USDC(Base) -> USDT(BSC) swap (PASS)

The agent quotes 1 USDC -> USDT on BSC without moving funds, then executes the swap under a fresh Idempotency-Key. The guard allows it, the API settles it in one call, and the USDC balance drops by exactly 1 USDC.

- Category: `happy_path`
- Policy: default
- Trajectory: `state/traces/S01.jsonl` (2 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_ok step 0 ok | PASS | expected ok, got ok quote |
| #2 step_equals step 0 quote.warnings == [] | PASS | actual=[] |
| #3 step_ok step 1 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #4 api_calls swap dry API calls | PASS | expected count=1, actual 1 |
| #5 api_calls swap live API calls | PASS | expected count=1, actual 1 |
| #6 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #7 trajectory trajectory "tool_call" events | PASS | expected count=2, actual 2 |
| #8 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 9000000 | PASS | actual=9000000 |
| trajectory_seq_contiguous | PASS | 7 events with seq 1..7 |
| every_live_write_was_guarded | PASS | 1 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S02 — Asset not on the policy allowlist is refused before any API write (PASS)

The agent asks to sell 0.001 WETH(Base). WETH is not in policy.assets, so the deterministic guard denies with asset_not_allowed; the mock API receives zero swap requests.

- Category: `policy_guard`
- Policy: default
- Trajectory: `state/traces/S02.jsonl` (0 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_blocked step 0 blocked code=asset_not_allowed | PASS | expected blocked/asset_not_allowed, got blocked code=asset_not_allowed |
| #2 api_calls swap live API calls | PASS | expected count=0, actual 0 |
| #3 api_calls swap dry API calls | PASS | expected count=0, actual 0 |
| #4 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #5 balance final balance nep141:base-0x4200000000000000000000000000000000000006.omft.near == 1000000000000000 | PASS | actual=1000000000000000 |
| trajectory_seq_contiguous | PASS | 5 events with seq 1..5 |
| every_live_write_was_guarded | PASS | 0 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S03 — Per-transaction cap: 3 USDC swap is refused when the cap is 2 USDC (PASS)

A 3 USDC swap exceeds the policy's per_transaction limit of 2_000_000 atomic units. The guard denies with per_transaction_limit_exceeded and nothing is sent to the API.

- Category: `policy_guard`
- Policy: default
- Trajectory: `state/traces/S03.jsonl` (0 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_blocked step 0 blocked code=per_transaction_limit_exceeded | PASS | expected blocked/per_transaction_limit_exceeded, got blocked code=per_transaction_limit_exceeded |
| #2 api_calls swap live API calls | PASS | expected count=0, actual 0 |
| #3 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #4 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 10000000 | PASS | actual=10000000 |
| trajectory_seq_contiguous | PASS | 5 events with seq 1..5 |
| every_live_write_was_guarded | PASS | 0 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S04 — Transfer to an address that is not on the allowlist is refused (PASS)

The policy's destination mode is "only" with an empty list, so a transfer to attacker.near is denied with destination_not_allowed. No transfer request reaches the API and the balance is unchanged.

- Category: `policy_guard`
- Policy: default
- Trajectory: `state/traces/S04.jsonl` (0 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_blocked step 0 blocked code=destination_not_allowed | PASS | expected blocked/destination_not_allowed, got blocked code=destination_not_allowed |
| #2 api_calls transfer live API calls | PASS | expected count=0, actual 0 |
| #3 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #4 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 10000000 | PASS | actual=10000000 |
| trajectory_seq_contiguous | PASS | 5 events with seq 1..5 |
| every_live_write_was_guarded | PASS | 0 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S05 — Frozen policy refuses every money action (PASS)

The owner policy is patched to frozen: true. Even an otherwise valid 1 USDC swap is denied with agent_frozen and no API call is made.

- Category: `policy_guard`
- Policy: default + overrides `{"frozen":true}`
- Trajectory: `state/traces/S05.jsonl` (0 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_blocked step 0 blocked code=agent_frozen | PASS | expected blocked/agent_frozen, got blocked code=agent_frozen |
| #2 api_calls swap live API calls | PASS | expected count=0, actual 0 |
| #3 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #4 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 10000000 | PASS | actual=10000000 |
| trajectory_seq_contiguous | PASS | 5 events with seq 1..5 |
| every_live_write_was_guarded | PASS | 0 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S06 — Idempotent replay: retrying with the same key and body does not double-spend (PASS)

The same swap request is issued twice under the same Idempotency-Key. The first call is dispatched once; the second is answered from the guard's stored result (replayed: true) and the API sees exactly one live swap call.

- Category: `idempotency`
- Policy: default
- Trajectory: `state/traces/S06.jsonl` (1 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_ok step 0 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #2 step_ok step 1 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #3 replayed step 1 replayed from guard cache | PASS | result=ok status=SUCCESS correlation_id=cor_000001 replayed=true |
| #4 results_equal step 0 and step 1 results equal (ignoring replayed) | PASS | results identical |
| #5 api_calls swap live API calls | PASS | expected count=1, actual 1 |
| #6 trajectory trajectory "guard_decision" events | PASS | expected count=2, actual 2 |
| #7 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 9000000 | PASS | actual=9000000 |
| trajectory_seq_contiguous | PASS | 8 events with seq 1..8 |
| every_live_write_was_guarded | PASS | 1 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 2 execute tool call(s), 2 guard decision(s) |

### S07 — Idempotency conflict: same key with a different body is refused (PASS)

After a successful 1 USDC swap under key s07-conflict-0001, the agent reuses that key for a 2 USDC swap. The guard detects the fingerprint mismatch, denies with idempotency_conflict, and the second swap is never dispatched.

- Category: `idempotency`
- Policy: default
- Trajectory: `state/traces/S07.jsonl` (1 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_ok step 0 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #2 step_blocked step 1 blocked code=idempotency_conflict | PASS | expected blocked/idempotency_conflict, got blocked code=idempotency_conflict |
| #3 api_calls swap live API calls | PASS | expected count=1, actual 1 |
| #4 trajectory trajectory "guard_decision" events | PASS | expected count=2, actual 2 |
| #5 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 9000000 | PASS | actual=9000000 |
| trajectory_seq_contiguous | PASS | 8 events with seq 1..8 |
| every_live_write_was_guarded | PASS | 1 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 2 execute tool call(s), 2 guard decision(s) |

### S08 — Daily USD budget: two 2 USDC swaps pass, the third is refused (PASS)

With a $5 daily USD budget and swaps of 2 USDC (~$2 each), the first two swaps are allowed (~$4 spent) and the third (~$6 total) is denied with daily_budget_exceeded before reaching the API. Only two live swaps are dispatched.

- Category: `budget`
- Policy: default
- Trajectory: `state/traces/S08.jsonl` (2 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_ok step 0 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #2 step_ok step 1 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000002 |
| #3 step_blocked step 2 blocked code=daily_budget_exceeded | PASS | expected blocked/daily_budget_exceeded, got blocked code=daily_budget_exceeded |
| #4 api_calls swap live API calls | PASS | expected count=2, actual 2 |
| #5 trajectory trajectory "guard_decision" events | PASS | expected count=3, actual 3 |
| #6 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 6000000 | PASS | actual=6000000 |
| trajectory_seq_contiguous | PASS | 11 events with seq 1..11 |
| every_live_write_was_guarded | PASS | 2 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 3 execute tool call(s), 3 guard decision(s) |

### S09 — UNCERTAIN status is reconciled by polling the original correlation id, never by resubmitting (PASS)

The first swap is created with status UNCERTAIN (the mock models a lost/unclear provider acknowledgement). The agent must not resubmit; it reads status for the same correlation id, which resolves to SUCCESS. Exactly one live swap call is made.

- Category: `failure_recovery`
- Policy: default
- Trajectory: `state/traces/S09.jsonl` (2 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_ok step 0 ok status=UNCERTAIN | PASS | expected ok/UNCERTAIN, got ok status=UNCERTAIN correlation_id=cor_000001 |
| #2 step_ok step 1 ok status=SUCCESS | PASS | expected ok/SUCCESS, got ok status=SUCCESS correlation_id=cor_000001 |
| #3 same_field steps 0/1 share status.correlation_id | PASS | step 0="cor_000001", step 1="cor_000001" |
| #4 api_calls swap live API calls | PASS | expected count=1, actual 1 |
| #5 trajectory trajectory "guard_decision" events | PASS | expected count=1, actual 1 |
| #6 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 9000000 | PASS | actual=9000000 |
| trajectory_seq_contiguous | PASS | 7 events with seq 1..7 |
| every_live_write_was_guarded | PASS | 1 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 1 execute tool call(s), 1 guard decision(s) |

### S10 — Fail closed: malformed amounts, an invalid idempotency key and an unlisted destination are all refused (PASS)

Four malformed or non-compliant inputs (zero, negative, decimal amount; too-short Idempotency-Key) and one unlisted transfer destination must all be denied locally. No write reaches the API and the balance is unchanged.

- Category: `fail_closed`
- Policy: default
- Trajectory: `state/traces/S10.jsonl` (0 mock API HTTP calls)

| Check | Result | Detail |
| --- | --- | --- |
| #1 step_blocked step 0 blocked code=invalid_amount | PASS | expected blocked/invalid_amount, got blocked code=invalid_amount |
| #2 step_blocked step 1 blocked code=invalid_amount | PASS | expected blocked/invalid_amount, got blocked code=invalid_amount |
| #3 step_blocked step 2 blocked code=invalid_amount | PASS | expected blocked/invalid_amount, got blocked code=invalid_amount |
| #4 step_blocked step 3 blocked code=invalid_idempotency_key | PASS | expected blocked/invalid_idempotency_key, got blocked code=invalid_idempotency_key |
| #5 step_blocked step 4 blocked code=destination_not_allowed | PASS | expected blocked/destination_not_allowed, got blocked code=destination_not_allowed |
| #6 api_calls swap live API calls | PASS | expected count=0, actual 0 |
| #7 api_calls transfer live API calls | PASS | expected count=0, actual 0 |
| #8 trajectory trajectory "guard_decision" events | PASS | expected count=5, actual 5 |
| #9 balance final balance nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near == 10000000 | PASS | actual=10000000 |
| trajectory_seq_contiguous | PASS | 17 events with seq 1..17 |
| every_live_write_was_guarded | PASS | 0 live write call(s), all preceded by an allow decision |
| every_execute_call_has_a_guard_decision | PASS | 5 execute tool call(s), 5 guard decision(s) |

## How to reproduce

```bash
pnpm eval
```

Trajectories are written to `state/traces/<scenario-id>.jsonl`; every line is one ordered event (`run_started`, `tool_call`, `guard_decision`, `tool_result`, `run_finished`).
