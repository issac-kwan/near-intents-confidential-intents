# Privacy Intent Audit Bundle

- **generated_at:** 2026-12-27T20:02:22.075966+00:00
- **profile:** balanced_defi
- **llm_mode:** mock
- **adapter_mode:** mock
- **execution_mode:** dry_run_only
- **final_status:** submitted

## 1. User Input (redacted)

```json
"Swap 123.46(redacted) USDC to BNB. notes: reach me at [email_redacted]"
```

## 2. Planner — Intent JSON

```json
{
  "status": "ok",
  "intent": {
    "from_token": "USDC",
    "to_token": "BNB",
    "amount": "123.46(redacted)",
    "privacy_level": "standard",
    "max_slippage_bps": 50,
    "deadline_sec": 300,
    "notes": "reach me at [email_redacted]"
  },
  "missing": [],
  "questions": [],
  "warnings": []
}
```

## 3. Firewall — Risk & Decision

```json
{
  "risk_score": 55,
  "decision": "WARN",
  "reasons": [
    "The exact amount has 4 decimal places; unique amounts are fingerprintable on-chain and can link this transaction to you.",
    "The notes field appears to contain personal information (email); notes are stored with the intent and can leak identity."
  ],
  "flags": [
    "amount_precision",
    "notes_pii"
  ],
  "suggested_fix": "Round the amount to at most 2 decimal places.; Remove personal information from the notes field.",
  "checks": {
    "amount_precision": 25,
    "notes_pii": 30
  }
}
```

### Diff (original → sanitized)

| field | original | sanitized | changed |
| --- | --- | --- | --- |
| from_token | USDC | USDC | no |
| to_token | BNB | BNB | no |
| amount | 123.46(redacted) | 123.46 | yes |
| privacy_level | standard | standard | no |
| max_slippage_bps | 50 | 50 | no |
| deadline_sec | 300 | 300 | no |
| notes | reach me at [email_redacted] |  | yes |

## 4. Validator — Quote Scores

| quote | solver | fee (bps) | slippage (bps) | output | privacy | verdict | reasons |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | silentbridge | 95 | 21 | 0.20(redacted) | 4/5 | valid | — |
| Q2 | fastflow | 25 | 4 | 0.21(redacted) | 3/5 | selected | — |
| Q3 | nearpath | 25 | 7 | 0.21(redacted) | 4/5 | valid | — |
| Q4 | quickrelay | 222 | 64 | 0.20(redacted) | 2/5 | rejected | privacy rating 2/5 is below the 3/5 required for privacy_level 'standard'; fee 222 bps exceeds the maximum 100 bps; estimated slippage 64 bps exceeds your cap of 50 bps |

**Decision:** selected

> Selected Q2 from solver 'fastflow': best output of 0.21(redacted) BNB with fee 25 bps, slippage 4 bps and privacy rating 3/5 (your minimum for 'standard' is 3/5). Chosen over other valid quotes (Q1, Q3) because it offers the best combination of output amount and fees. Rejected: Q4 — privacy rating 2/5 is below the 3/5 required for privacy_level 'standard'; fee 222 bps exceeds the maximum 100 bps; estimated slippage 64 bps exceeds your cap of 50 bps.

## 5. Submission Receipt (dry-run only — no live swap)

```json
{
  "status": "SUBMITTED",
  "intent_id": "mock_intent_ed14be08f7634769",
  "quote_id": "Q2",
  "chain": "mock",
  "dry_run": true,
  "live": false,
  "mode": "mock",
  "note": "Mock submission — no chain interaction occurred."
}
```

---
_Every field passed through the centralized redaction pipeline (src/telemetry.py) before export._
