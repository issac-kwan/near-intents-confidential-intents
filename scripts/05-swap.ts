/**
 * Day 1 — step 5: the first live swap, sent through the Day 2 guarded tool layer.
 *
 * Flow: load the live policy (authoritative) → build deterministic guard + JSONL trajectory →
 * executeSwap() checks policy locally, records the Idempotency-Key, dispatches once, polls
 * status. If anything is denied locally, no API write is made.
 *
 * Needs: AGENT_EXECUTE=true, NEAR_INTENTS_AGENT_API_KEY, AGENT_ID, AGENT_GRANT_TOKEN (or
 *        state/grant.json from `pnpm d1:issue-grant`).
 * Run: pnpm d1:swap
 */
import { join } from "node:path";
import { createClient } from "../src/client.js";
import { parseEnv, requireExecute, required } from "../src/env.js";
import { createRuntime, resolveLivePolicy } from "../src/runtime.js";
import { readState, writeState, type SavedGrant } from "../src/state.js";

async function main() {
  const env = parseEnv();
  requireExecute(env, "execute a live swap");

  const agentId = required(env.AGENT_ID, "AGENT_ID");
  const grantToken =
    env.AGENT_GRANT_TOKEN ?? readState<SavedGrant>(env.AGENT_STATE_DIR, "grant.json")?.token;
  if (!grantToken) throw new Error("AGENT_GRANT_TOKEN is required (or run pnpm d1:issue-grant)");

  // One client per grant: it sends X-Grant-Token on money actions.
  const api = createClient({
    apiUrl: env.NEAR_INTENTS_AGENT_API_URL,
    apiKey: required(env.NEAR_INTENTS_AGENT_API_KEY, "NEAR_INTENTS_AGENT_API_KEY"),
    grantToken,
  });

  const { policy, source, revision } = await resolveLivePolicy(api, agentId, env.AGENT_POLICY_PATH);
  console.log(`Guard policy source: ${source}${revision !== null ? ` (revision ${revision})` : ""}`);

  const runtime = createRuntime({
    api,
    agentId,
    policy,
    statePath: join(env.AGENT_STATE_DIR, "guard-state.json"),
    traceDir: env.TRACE_DIR,
    runId: `swap_${Date.now().toString(36)}`,
    waitMs: 30_000,
    maxPolls: 8,
  });

  try {
    const result = await runtime.tools.executeSwap({
      origin_asset: env.AGENT_ORIGIN_ASSET,
      destination_asset: env.AGENT_DESTINATION_ASSET,
      amount: env.AGENT_AMOUNT,
      ...(env.AGENT_MIN_AMOUNT_OUT ? { min_amount_out: env.AGENT_MIN_AMOUNT_OUT } : {}),
    });

    writeState(env.AGENT_STATE_DIR, "last-swap.json", {
      agent_id: agentId,
      result,
      trace_file: runtime.traceFile,
      saved_at: new Date().toISOString(),
    });

    runtime.finish({ ok: result.ok, ...(result.ok ? { status: result.status.status } : {}) });
    console.log(JSON.stringify({ result, trace_file: runtime.traceFile }, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    runtime.finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
