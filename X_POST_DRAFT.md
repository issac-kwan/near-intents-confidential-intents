# X Post Draft — Trivium Launch

**Character count target:** ≤ 280 chars (plus thread for details)

---

## Main tweet (279 chars)

> Trivium is live: the Privacy Firewall for AI Wallets on BNB Chain & NEAR Intents 🔐
>
> 3-agent pipeline (Planner → Firewall → Validator) that turns raw prompts into policy-guarded, redacted intents — with persistent audit, live LLM, and a public demo that executes real confidential swaps.
>
> https://trivium-production-9d19250e.up.railway.app
>
> #BNBPrivacyHack #NEARIntents #ConfidentialAgents

---

## Thread (reply to main)

**1/8** The problem: AI wallets paste raw user prompts (amounts, PII, wallet addresses, notes) straight into solvers or LLM context. No privacy, no policy, no audit trail.

**2/8** Trivium sits between the AI and the wallet/NEAR Intents Agent API:
- Planner extracts intent (deterministic-first; live LLM only gap-fills missing core fields)
- Firewall redacts PII, rounds fingerprintable amounts, enforces `confidential: true`, caps slippage/USD budgets — `ALLOW / WARN / BLOCK` with human-in-the-loop diff
- Validator scores quotes for privacy + fairness; never submits without Firewall approval

**3/8** Everything is **fail-closed**: unknown/malformed input = `BLOCK` or `WARN`, never silent pass. 283 tests, 101 adversarial evals, 14 boundary checks, redaction audit PASS, baseline gate PASS.

**4/8** Persistent audit: SQLite (WAL) on Railway volume, append-only + SHA-256 hash chain. `GET /api/audit/{ref}` returns full bundle + integrity flags. 90-day retention. No secrets ever stored (keys, grants, raw notes, addresses all redacted pre-write).

**5/8** Live LLM in production: `QuotaLLMClient` (20/min, 500/day UTC) wrapping hardened OpenAI-compatible client. Planner only calls it when deterministic parse lacks `from_token`/`to_token`/`amount`. Injection & quarantined notes always excluded. Errors fall back to deterministic path.

**6/8** Public bounded live demo (opt-in, fail-closed): one preset (0.1 USDC Base → USDT BSC on confidential balance), caps 0.1 USDC/tx, $1/day, 5/hr, single-flight wallet, per-IP 6/min, kill switch. Dry-quote preflight + explicit confirm, idempotency write-ahead, status polling, correlation-id resolution, redacted audit. Dry-run flows unchanged.

**7/8** SLA targets documented: 99.5% monthly uptime, p95 ≤ 5s (mock) / ≤ 15s (live LLM) / ≤ 6s (live quote), audit write synchronous-before-response. `/healthz` `/readyz` `/api/status` public for external monitors. See `docs/SLA.md`.

**8/8** Built for the BNB Privacy Hackathon — NEAR Intents: Confidential Intents track. **Nomination: Confidential Agents** (core flow = confidential balance swaps settling on NEAR private shard).

Try the Console: https://trivium-production-9d19250e.up.railway.app/console
Repo: https://github.com/issac-kwan/near-intents-confidential-intents

#BNBPrivacyHack #NEARIntents #ConfidentialIntents #ConfidentialAgents #AIWallet #Privacy