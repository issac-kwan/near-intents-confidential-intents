# Privacy Intent Audit Bundle

- **generated_at:** 2026-12-25T22:01:07.660471+00:00
- **profile:** strict_paranoid
- **llm_mode:** mock
- **final_status:** rejected_all_quotes

## 1. User Input (redacted)

```json
"Swap 123.46(redacted) USDC to BNB privately"
```

## 2. Planner — Intent JSON

```json
{
  "status": "ok",
  "intent": {
    "from_token": "USDC",
    "to_token": "BNB",
    "amount": "123.46(redacted)",
    "privacy_level": "high",
    "max_slippage_bps": 50,
    "deadline_sec": 300,
    "notes": ""
  },
  "missing": [],
  "questions": [],
  "warnings": []
}
```

## 3. Firewall — Risk & Decision

```json
{
  "risk_score": 25,
  "decision": "WARN",
  "reasons": [
    "The exact amount has 4 decimal places; unique amounts are fingerprintable on-chain and can link this transaction to you."
  ],
  "flags": [
    "amount_precision"
  ],
  "suggested_fix": "Round the amount to at most 2 decimal places.",
  "checks": {
    "amount_precision": 25
  }
}
```

### Diff (original → sanitized)

| field | original | sanitized | changed |
| --- | --- | --- | --- |
| from_token | USDC | USDC | no |
| to_token | BNB | BNB | no |
| amount | 123.46(redacted) | 123.46 | yes |
| privacy_level | high | high | no |
| max_slippage_bps | 50 | 50 | no |
| deadline_sec | 300 | 300 | no |
| notes |  |  | no |

## 4. Validator — Quote Scores

| quote | solver | fee (bps) | slippage (bps) | output | privacy | verdict | reasons |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | silentbridge | 95 | 21 | 0.20(redacted) | 4/5 | rejected | privacy rating 4/5 is below the 5/5 required for privacy_level 'high'; fee 95 bps exceeds the maximum 50 bps |
| Q2 | fastflow | 25 | 4 | 0.21(redacted) | 3/5 | rejected | privacy rating 3/5 is below the 5/5 required for privacy_level 'high' |
| Q3 | nearpath | 25 | 7 | 0.21(redacted) | 4/5 | rejected | privacy rating 4/5 is below the 5/5 required for privacy_level 'high' |
| Q4 | quickrelay | 222 | 64 | 0.20(redacted) | 2/5 | rejected | privacy rating 2/5 is below the 5/5 required for privacy_level 'high'; fee 222 bps exceeds the maximum 50 bps; estimated slippage 64 bps exceeds your cap of 50 bps |

**Decision:** reject_all

> All 4 quotes were rejected — nothing was submitted:
  - Q1: privacy rating 4/5 is below the 5/5 required for privacy_level 'high'; fee 95 bps exceeds the maximum 50 bps.
  - Q2: privacy rating 3/5 is below the 5/5 required for privacy_level 'high'.
  - Q3: privacy rating 4/5 is below the 5/5 required for privacy_level 'high'.
  - Q4: privacy rating 2/5 is below the 5/5 required for privacy_level 'high'; fee 222 bps exceeds the maximum 50 bps; estimated slippage 64 bps exceeds your cap of 50 bps.

---
_Every field passed through the centralized redaction pipeline (src/telemetry.py) before export._
