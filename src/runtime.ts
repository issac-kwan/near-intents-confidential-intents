import { join } from "node:path";
import type { AgentApi } from "@near-intents-agent-api/sdk";
import { priceTable } from "./assets.js";
import { DeterministicGuard, type PriceTable } from "./guard.js";
import { type GuardPolicy, loadPolicyFile, parsePolicy } from "./policy.js";
import { AgentTools } from "./tools.js";
import { newRunId, TrajectoryLogger } from "./trajectory.js";

/**
 * Wires the deterministic guard + tool layer + trajectory logger for either the offline mock
 * or the live API.
 */

export type RuntimeOptions = {
  api: AgentApi;
  agentId: string;
  policy: GuardPolicy;
  prices?: PriceTable;
  statePath?: string;
  traceDir?: string;
  runId?: string;
  /** Disable the on-disk JSONL trajectory (in-memory only) when null. */
  traceFile?: string | null;
  /** Set false to start a fresh trace file when reusing a fixed run/file name. */
  appendTrace?: boolean;
  maxPolls?: number;
  waitMs?: number;
  now?: () => number;
};

export function createRuntime(options: RuntimeOptions) {
  const runId = options.runId ?? newRunId();
  const traceFile =
    options.traceFile === undefined
      ? join(options.traceDir ?? "state/traces", `${runId}.jsonl`)
      : options.traceFile;
  const logger = new TrajectoryLogger({ runId, filePath: traceFile, append: options.appendTrace });
  const guard = new DeterministicGuard({
    policy: options.policy,
    prices: options.prices ?? priceTable(),
    ...(options.statePath ? { statePath: options.statePath } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const tools = new AgentTools({
    api: options.api,
    agentId: options.agentId,
    guard,
    logger,
    ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
    ...(options.waitMs !== undefined ? { waitMs: options.waitMs } : {}),
  });
  logger.event("run_started", {
    agent_id: options.agentId,
    policy: {
      frozen: options.policy.frozen,
      actions: options.policy.actions,
      confidential: options.policy.confidential,
      owner_approval: options.policy.owner_approval,
      assets: options.policy.assets === "any" ? "any" : options.policy.assets.length,
      budget: options.policy.budget,
      max_actions_per_hour: options.policy.max_actions_per_hour,
    },
  });
  let finished = false;
  const finish = (summary: Record<string, unknown> = {}) => {
    if (finished) return;
    finished = true;
    logger.event("run_finished", {
      ...summary,
      tool_calls: logger.events.filter((e) => e.type === "tool_call").length,
      guard_denials: logger.events.filter((e) => e.type === "guard_decision" && e.decision === "deny").length,
    });
  };
  return { runId, logger, guard, tools, traceFile, finish };
}

/**
 * Resolves the policy the guard should enforce for a live agent: the policy currently applied
 * on the API (authoritative), falling back to the local policy-as-code file for mock runs.
 */
export async function resolveLivePolicy(
  api: AgentApi,
  agentId: string,
  localPolicyPath: string,
): Promise<{ policy: GuardPolicy; source: "live" | "local"; revision: number | null }> {
  try {
    const view = await api.getPolicy(agentId);
    if (view.policy) {
      return { policy: parsePolicy(view.policy), source: "live", revision: view.revision };
    }
  } catch {
    // Fall through to the local policy file (e.g. offline/mock usage).
  }
  return { policy: await loadPolicyFile(localPolicyPath), source: "local", revision: null };
}
