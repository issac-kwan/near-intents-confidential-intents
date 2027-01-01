# Video Pitch Outline — Trivium (≤ 3 minutes)

**Target length:** 2:30–3:00  
**Format:** Screen-recorded demo + voiceover (no facecam required)  
**Resolution:** 1080p / 30 fps  
**Audio:** Clear narration, minimal background music

---

## Structure (beat by beat)

| Time | Segment | Visual / Action | Narration |
|---|---|---|---|
| 0:00–0:12 | **Hook** | Landing page hero: "The Privacy Firewall for AI Wallets on BNB Chain & NEAR Intents" | "AI wallets are powerful — but they leak. Raw prompts with exact amounts, emails, wallet addresses go straight to solvers and LLMs. Trivium stops that." |
| 0:12–0:25 | **The problem** | Before/After interactive demo: toggle "Before · Raw" → "After · Guarded". Show PII (email), 5-decimal amount, no confidentiality. Then show guarded: coarsened amount, notes stripped, PII redacted, `confidential: true`. | "This is a real swap prompt. Before Trivium: fingerprintable amount, PII in notes, no privacy routing. After: amount rounded, notes gone, email redacted, confidential balance requested." |
| 0:25–0:45 | **3-Agent pipeline** | Console at `/console`: type "Swap 100 USDC to BNB privately", pick `balanced_defi`, hit Run. Show the 3 steps expand: Planner JSON, Firewall decision (ALLOW), Validator quote table (selected quote highlighted). | "Three agents, deterministic first. Planner extracts intent. Firewall enforces policy — redacts, rounds, caps slippage, forces confidential routing. Validator scores quotes for privacy and fairness. No live LLM needed unless a core field is missing." |
| 0:45–1:05 | **WARN human-in-the-loop** | Type a risky prompt: "Swap 123.4567 USDC to BNB". Show WARN panel: risk_score, reasons, side-by-side diff (123.4567 → 123.46). Click "Approve safe version" → submitted. | "When the Firewall sees a privacy risk — over-precise amount here — it pauses with WARN. You see the exact diff and choose: safe version, original, or cancel. The approved intent is what reaches the validator." |
| 1:05–1:25 | **Persistent audit & integrity** | Click "Download audit" → open the `.md`. Show `audit_ref`, `audit_sha256`, `audit_entry_hash`. Open `/api/audit/{ref}` in browser → show `integrity: "ok"`. | "Every run is persisted to an append-only SQLite store on a Railway volume, with a SHA-256 hash chain. The audit bundle is redacted before write, and you can verify integrity on read. No secrets — keys, grants, addresses, raw notes — ever touch disk." |
| 1:25–1:45 | **Live LLM + production hardening** | `/api/status` JSON: show `llm.mode: "live"`, `quota` object, `components.audit_store.persistent: true`, `sla.targets`. | "Production has a live LLM (gpt-4o-mini) behind a hard quota: 20 calls/minute, 500/day. The planner only queries it when deterministic parsing lacks a core field. Injection and quarantined notes are never sent. Any error falls back to the deterministic path — no request fails because of the LLM." |
| 1:45–2:10 | **Live confidential swap demo** | Landing page "Live Demo" panel: show status badge `LIVE`, caps remaining (0.1 USDC/tx, $1/day, 5/hr). Click "Get dry quote" → show quote + warnings `[]`. Check the "real funds" box → click "Execute live swap" → progress timeline (quote → submitted → settling → SUCCESS). Show correlation id, then `/api/audit/{ref}` for the live run. | "The public demo executes a real confidential swap on the agent's confidential balance: 0.1 USDC on Base → USDT on BSC, settling on the NEAR private shard. Hard caps: 0.1 USDC per tx, $1 daily, 5 actions/hour, single-flight wallet lock, per-IP rate limit, env kill switch. Idempotency is write-ahead — crash or retry never double-spends." |
| 2:10–2:30 | **SLA & operational visibility** | `/readyz` 200, `/healthz` 200, `/api/status` showing `status: "operational"`, uptime, version. Mention external uptime monitor. | "Liveness, readiness, and full operational status are public endpoints. SLA targets: 99.5% monthly uptime, p95 latency targets per endpoint, audit write synchronous-before-response. Documented honestly in `docs/SLA.md`." |
| 2:30–2:50 | **What this enables** | Quick montage: extension popup (BNB Fingerprint test → BLOCK), cURL integration tab, policy profiles. | "Trivium is middleware — not a wallet. Drop it in front of an AI copilot, a DAO treasury, or the NEAR Intents Agent API. The host keeps keys; Trivium enforces privacy and policy. Chrome extension for quick prompt testing. Three policy profiles. Copy-paste cURL/TypeScript/Python integration." |
| 2:50–3:00 | **Close + links** | Repo URL, live site, X handle. | "Built for the BNB Privacy Hackathon — NEAR Intents Confidential Intents track. Nomination: Confidential Agents. Repo: github.com/issac-kwan/near-intents-confidential-intents. Live: trivium-production-9d19250e.up.railway.app. Thanks for watching." |

---

## Recording tips

1. **Clean browser profile** — no extensions visible, bookmarks bar hidden.
2. **Resize window** to 1280×720 or 1920×1080 for consistent framing.
3. **Use OBS / ScreenFlow / QuickTime** — record system audio + mic.
4. **Do 2–3 takes** per segment; splice in editor (DaVinci Resolve, CapCut, iMovie).
5. **Add captions** (YouTube auto-captions + manual cleanup).
6. **Background music** — very low volume, royalty-free (e.g., StreamBeats, YouTube Audio Library).
7. **Export** H.264 / AAC, 1080p, ≤ 100 MB.

---

## Assets to prepare beforehand

- [ ] Landing page loaded at `https://trivium-production-9d19250e.up.railway.app`
- [ ] Console at `/console` with fresh session
- [ ] Extension installed (unpacked) and pointing at local backend for the BNB Fingerprint test
- [ ] `/api/status`, `/readyz`, `/healthz` bookmarked for quick access
- [ ] A fresh audit ref from a recent run (copy from console download)
- [ ] Terminal with `python3 evals/run_evals.py` passing (for B-roll if needed)

---

## Post-production checklist

- [ ] Trim to ≤ 3:00
- [ ] Normalize audio levels (voiceover ~ -6 dB, music ~ -24 dB)
- [ ] Add lower-third for each segment title
- [ ] Blur any accidental secrets (none should appear, but double-check)
- [ ] End screen with links (GitHub, live site, X)
- [ ] Upload to YouTube (unlisted) + X video + HackQuest submission