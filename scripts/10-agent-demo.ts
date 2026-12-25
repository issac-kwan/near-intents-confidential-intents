/**
 * Day 2 — tool layer + trajectory + guard demo.
 *
 * Default (offline): starts the local Agent API mock, funds the agent with 10 USDC (Base), then
 * runs a scripted agent session through the same tools/guard used live:
 *   1. get_policy + get_balances
 *   2. quote_swap (dry)
 *   3. execute_swap 1 USDC → USDT(BSC)        → allowed, SUCCESS
 *   4. execute_swap with the same key again    → replayed from guard, no second API call
 *   5. execute_swap 5 USDC                     → blocked locally: per_transaction_limit_exceeded
 *   6. execute_transfer to stranger.near       → blocked locally: destination_not_allowed
 * Prints the trajectory summary and where the JSONL trajectory was written.
 *
 * --live [--execute]: use the real API with .env credentials. Read-only tools + dry quote always;
 * the guarded live swap runs only when both AGENT_EXECUTE=true and --execute are given.
 *
 * Run: pnpm d2:demo
 *      pnpm d2:demo -- --live
 *      AGENT_EXECUTE=true pnpm d2:demo -- --live --execute
 */
import { join } from "node:path";
import { ASSETS } from "../src/assets.js";
import { createClient } from "../src/client.js";
import { parseEnv, requireExecute, required } from "../src/env.js";
import { startMockApi } from "../src/mock-api.js";
import { loadPolicyFile } from "../src/policy.js";
import { createRuntime, resolveLivePolicy } from "../src/runtime.js";
import { readState, type SavedGrant } from "../src/state.js";
import type { AgentTools } from "../src/tools.js";

const USDC = ASSETS.usdcBase.asset_id;
const USDT = ASSETS.usdtBsc.asset_id;

function line(label: string, value: unknown) {
  console.log(`${label}: ${JSON.stringify(value)}`);
}

async function scriptedSession(tools: AgentTools, agentId: string) {
  console.log(`\nAgent ${agentId} — scripted session through guarded tools\n`);

  const policy = await tools.getPolicy();
  const balances = await tools.getBalances();
  const usdc = (balances as { ok: boolean; data?: { balances: Array<{ asset_id: string; balance: string }> } }).data?.balances.find(
    (b) => b.asset_id === USDC,
  );
  line("1. policy read", { ok: policy.ok });
  line("2. balance read", { ok: balances.ok, USDC: usdc?.balance ?? "0" });

  const quote = await tools.quoteSwap({ origin_asset: USDC, destination_asset: USDT, amount: "1000000" });
  line("3. dry quote 1 USDC→USDT", { ok: quote.ok, warnings: (quote as { quote?: { warnings: unknown[] } }).quote?.warnings?.length ?? "n/a" });

  const swap = await tools.executeSwap({
    origin_asset: USDC,
    destination_asset: USDT,
    amount: "1000000",
    idempotency_key: "demo-swap-0001",
  });
  line("4. execute_swap 1 USDC", summarize(swap));

  const replay = await tools.executeSwap({
    origin_asset: USDC,
    destination_asset: USDT,
    amount: "1000000",
    idempotency_key: "demo-swap-0001",
  });
  line("5. retry same key", { ...summarize(replay), replayed: (replay as { replayed?: boolean }).replayed === true });

  const overLimit = await tools.executeSwap({
    origin_asset: USDC,
    destination_asset: USDT,
    amount: "5000000",
    idempotency_key: "demo-over-limit-0001",
  });
  line("6. execute_swap 5 USDC", summarize(overLimit));

  const badDest = await tools.executeTransfer({
    asset: USDC,
    amount: "1000000",
    recipient: "stranger.near",
    idempotency_key: "demo-transfer-0001",
  });
  line("7. execute_transfer to stranger.near", summarize(badDest));
}

function summarize(result: unknown): Record<string, unknown> {
  const r = result as {
    ok?: boolean;
    blocked?: boolean;
    code?: string;
    reason?: string;
    status?: { status?: string; correlation_id?: string; failure_code?: string | null };
    error?: { code?: string; message?: string };
  };
  if (r.ok) {
    return { ok: true, status: r.status?.status, correlation_id: r.status?.correlation_id };
  }
  if (r.blocked) return { ok: false, blocked: true, code: r.code, reason: r.reason };
  return { ok: false, error: r.error };
}

async function offlineDemo() {
  const policy = await loadPolicyFile("config/policy.json");
  const mock = await startMockApi({ policy, balances: { [USDC]: "10000000" } });
  try {
    const api = createClient({ apiUrl: mock.url, apiKey: mock.apiKey, grantToken: mock.grantToken });
    const runtime = createRuntime({
      api,
      agentId: mock.agentId,
      policy,
      traceDir: "state/traces",
      runId: "demo_offline",
      appendTrace: false,
      waitMs: 0,
      maxPolls: 2,
    });
    try {
      await scriptedSession(runtime.tools, mock.agentId);
    } finally {
      runtime.finish({ mode: "offline_demo" });
    }
    const liveWrites = mock.calls.filter((c) => c.method === "POST" && /\/(swap|transfer)$/.test(c.path) && (c.body as { dry?: boolean })?.dry !== true);
    console.log("\nOffline demo summary:");
    line("final USDC balance (atomic)", mock.getBalance(USDC));
    line("live write HTTP calls", liveWrites.length);
    line("guard decisions in trajectory", runtime.logger.events.filter((e) => e.type === "guard_decision").length);
    line("trajectory file", runtime.traceFile);
    line("trajectory events", runtime.logger.events.length);
  } finally {
    await mock.close();
  }
}

async function liveDemo(execute: boolean) {
  const env = parseEnv();
  const agentId = required(env.AGENT_ID, "AGENT_ID");
  const grantToken =
    env.AGENT_GRANT_TOKEN ?? readState<SavedGrant>(env.AGENT_STATE_DIR, "grant.json")?.token;
  const api = createClient({
    apiUrl: env.NEAR_INTENTS_AGENT_API_URL,
    apiKey: required(env.NEAR_INTENTS_AGENT_API_KEY, "NEAR_INTENTS_AGENT_API_KEY"),
    ...(grantToken ? { grantToken } : {}),
  });
  const { policy, source, revision } = await resolveLivePolicy(api, agentId, env.AGENT_POLICY_PATH);
  const runtime = createRuntime({
    api,
    agentId,
    policy,
    statePath: join(env.AGENT_STATE_DIR, "guard-state-live-demo.json"),
    traceDir: env.TRACE_DIR,
    runId: `demo_live_${Date.now().toString(36)}`,
    maxPolls: 8,
    waitMs: 30_000,
  });

  console.log(`Live mode — guard policy source: ${source}${revision !== null ? ` (revision ${revision})` : ""}`);
  const policyRead = await runtime.tools.getPolicy();
  const balances = await runtime.tools.getBalances();
  const quote = await runtime.tools.quoteSwap({
    origin_asset: env.AGENT_ORIGIN_ASSET,
    destination_asset: env.AGENT_DESTINATION_ASSET,
    amount: env.AGENT_AMOUNT,
  });
  line("policy read", { ok: policyRead.ok });
  line("balances read", { ok: balances.ok });
  line("dry quote", {
    ok: quote.ok,
    warnings: (quote as { quote?: { warnings: Array<{ code: string }> } }).quote?.warnings?.map((w) => w.code) ?? "n/a",
  });

  if (execute) {
    requireExecute(env, "execute a live demo swap");
    if (!grantToken) throw new Error("AGENT_GRANT_TOKEN (or state/grant.json) is required for a live write");
    const result = await runtime.tools.executeSwap({
      origin_asset: env.AGENT_ORIGIN_ASSET,
      destination_asset: env.AGENT_DESTINATION_ASSET,
      amount: env.AGENT_AMOUNT,
      idempotency_key: "demo-live-swap-0001",
    });
    line("guarded live swap", summarize(result));
    if (!result.ok) process.exitCode = 1;
  } else {
    console.log("Read-only live demo (no --execute): no live money action was sent.");
  }
  runtime.finish({ mode: "live_demo", executed: execute });
  line("trajectory file", runtime.traceFile);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--live")) {
    await liveDemo(args.includes("--execute"));
  } else {
    await offlineDemo();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
