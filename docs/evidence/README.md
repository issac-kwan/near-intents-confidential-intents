# Evidence checklist (live Day 1 run)

The repository's offline results are reproducible locally with `pnpm eval` and `pnpm d2:demo`.
This folder holds human-collected evidence from the **live mainnet** Day 1 run (no secrets, no raw grant tokens).

Already collected:

- `day1-public-check.txt` — live `GET /v1/network`, `GET /v1/tokens`, BSC asset confirmation and local policy check (no API key needed).
- `day1-check.txt` — live `pnpm d1:check`: `whoami` tenant proof, tokens/BSC assets, policy validation and owner key format check (no API key or private key).
- `day3-dashboard.png`, `day3-run-demo.png`, `day3-evals.png` — local Day 3 dashboard over the demo trajectory, run detail (swaps + guard decisions + timeline) and rendered `EVAL_REPORT.md`.

Collect after funding the owner account and agent (see the README runbook):

- [ ] `pnpm d1:owner-status` showing `On-chain: ACTIVE`.
- [ ] `01-create-agent` output: `agent_id`, `correlation_id`, agent status/revision (no private keys or signed payloads).
- [ ] `02-issue-grant` output: `grant_id`, label, `expires_at` — **do not save the grant token**.
- [ ] `03-fund` output: `deposit_address`, `memo`, `min_amount`, `expires_at`, deposit `correlation_id`; Base transaction hash for the deposit transfer (default 0.15 USDC).
- [ ] `07-status <deposit_id>` final `SUCCESS` status.
- [ ] `04-quote` output: dry quote USDC(Base) → USDT(BSC) and `warnings: []`.
- [ ] `05-swap` output: `SUCCESS`, `correlation_id`, `trace_file`; Base/BSC explorer links if provided.
- [ ] `06-inspect` output: policy revision/hash, usage, final USDC(Base) and USDT(BSC) balances.
- [ ] Screenshots for the submission: terminal outputs, `EVAL_REPORT.md`, dashboard/video frames.

Never commit `.env`, `state/grant.json`, raw grant tokens or private keys.
