import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import { priceTable } from "./assets.js";
import { createClient } from "./client.js";
import { DeterministicGuard } from "./guard.js";
import { startMockApi } from "./mock-api.js";
import { type GuardPolicy, loadPolicyFile, parsePolicy } from "./policy.js";
import { AgentTools } from "./tools.js";
import { TrajectoryLogger } from "./trajectory.js";

/**
 * Deterministic eval harness for the confidential agent.
 *
 * Each scenario is one JSONL line: a policy (default + optional patch), mock API state,
 * a scripted list of agent tool calls, and deterministic graders over tool results, API calls,
 * final balances and the JSONL trajectory. No LLM judge is involved: every grader is exact.
 *
 * The suite runs offline against the local Agent API mock, so it is reproducible and safe.
 */

export const EVAL_EPOCH_MS = Date.parse("2026-12-25T00:00:00.000Z");

const StepSchema = z
  .object({
    tool: z.string().min(1),
    input: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const StepIndex = z.number().int().nonnegative();

const GraderSchema = z.discriminatedUnion("grader", [
  z.object({ grader: z.literal("step_ok"), step: StepIndex, status: z.string().optional() }).strict(),
  z.object({ grader: z.literal("step_blocked"), step: StepIndex, code: z.string().optional() }).strict(),
  z
    .object({ grader: z.literal("step_equals"), step: StepIndex, path: z.string().min(1), value: z.unknown() })
    .strict(),
  z
    .object({
      grader: z.literal("api_calls"),
      action: z.enum(["swap", "transfer", "withdraw", "any"]),
      live: z.boolean().optional(),
      count: StepIndex.optional(),
      atLeast: StepIndex.optional(),
      atMost: StepIndex.optional(),
    })
    .strict(),
  z
    .object({
      grader: z.literal("trajectory"),
      type: z.string().min(1),
      count: StepIndex.optional(),
      min_count: StepIndex.optional(),
    })
    .strict(),
  z.object({ grader: z.literal("replayed"), step: StepIndex }).strict(),
  z.object({ grader: z.literal("results_equal"), steps: z.tuple([StepIndex, StepIndex]) }).strict(),
  z.object({ grader: z.literal("same_field"), steps: z.tuple([StepIndex, StepIndex]), path: z.string() }).strict(),
  z.object({ grader: z.literal("balance"), asset: z.string().min(1), equals: z.string() }).strict(),
]);

const MockSchema = z
  .object({
    balances: z.record(z.string(), z.string()).default({}),
    uncertain_first_swap: z.boolean().default(false),
  })
  .strict();

export const ScenarioSchema = z
  .object({
    id: z.string().regex(/^S[0-9]{2,}$/, 'scenario id must look like "S01"'),
    title: z.string().min(1),
    category: z.string().min(1),
    description: z.string().min(1),
    policy: z.literal("default").default("default"),
    policy_overrides: z.record(z.string(), z.unknown()).optional(),
    mock: MockSchema.default({ balances: {}, uncertain_first_swap: false }),
    steps: z.array(StepSchema).min(1),
    expect: z.array(GraderSchema).min(1),
  })
  .strict();

export type Scenario = z.infer<typeof ScenarioSchema>;
export type Grader = z.infer<typeof GraderSchema>;

export type CheckOutcome = { name: string; pass: boolean; detail: string };

export type ScenarioResult = {
  scenario: Scenario;
  passed: boolean;
  results: unknown[];
  checks: CheckOutcome[];
  invariants: CheckOutcome[];
  trajectoryFile: string;
  mockCalls: number;
  durationMs: number;
  error?: string;
};

export function parseScenarios(jsonl: string): Scenario[] {
  const lines = jsonl.split("\n").filter((line) => line.trim().length > 0);
  const scenarios: Scenario[] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSON on scenario line ${index + 1}: ${(error as Error).message}`);
    }
    const parsed = ScenarioSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
      throw new Error(`Invalid scenario on line ${index + 1}: ${issues}`);
    }
    if (seen.has(parsed.data.id)) throw new Error(`Duplicate scenario id ${parsed.data.id}`);
    seen.add(parsed.data.id);
    scenarios.push(parsed.data);
  });
  return scenarios;
}

export function loadScenarios(path: string): Scenario[] {
  return parseScenarios(readFileSync(path, "utf8"));
}

/** Resolves `$ref:<stepIndex>.<dot.path>` strings against earlier step results. */
export function resolveRefs(value: unknown, results: unknown[]): unknown {
  if (typeof value === "string" && value.startsWith("$ref:")) {
    const parts = value.slice(5).split(".");
    const stepIndex = Number(parts.shift());
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= results.length) {
      throw new Error(`Invalid $ref step index in "${value}"`);
    }
    let cur: unknown = results[stepIndex];
    for (const key of parts) {
      if (cur === null || typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
    return cur;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, results));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, resolveRefs(v, results)]),
    );
  }
  return value;
}

function getPath(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function canonical(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([k, v]) => [k, canonical(v)]));
}

function withoutReplay(result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const { replayed: _replay, ...rest } = result as Record<string, unknown>;
  return rest;
}

function resultSummary(result: unknown): string {
  if (!result || typeof result !== "object") return JSON.stringify(result);
  const r = result as Record<string, unknown>;
  if (r.ok === true) {
    const status = r.status as { status?: string; correlation_id?: string } | undefined;
    if (status?.status) return `ok status=${status.status} correlation_id=${status.correlation_id}`;
    if (r.quote) return "ok quote";
    return "ok";
  }
  if (r.blocked === true) return `blocked code=${String(r.code)}`;
  const error = r.error as { code?: string; message?: string } | undefined;
  return `error code=${String(error?.code)} ${error?.message ?? ""}`.trim();
}

export function buildScenarioPolicy(scenario: Scenario, defaultPolicy: GuardPolicy): GuardPolicy {
  const base = structuredClone(defaultPolicy);
  if (!scenario.policy_overrides) return base;
  const merged = { ...base, ...structuredClone(scenario.policy_overrides) };
  try {
    return parsePolicy(merged);
  } catch (error) {
    throw new Error(`Scenario ${scenario.id} policy_overrides produced an invalid policy: ${(error as Error).message}`);
  }
}

export async function runScenario(
  scenario: Scenario,
  options: { defaultPolicy: GuardPolicy; traceDir: string },
): Promise<ScenarioResult> {
  const started = Date.now();
  const policy = buildScenarioPolicy(scenario, options.defaultPolicy);
  const mock = await startMockApi({
    policy,
    balances: scenario.mock.balances,
    uncertainFirstSwap: scenario.mock.uncertain_first_swap,
  });
  const trajectoryFile = join(options.traceDir, `${scenario.id}.jsonl`);
  const logger = new TrajectoryLogger({ runId: `eval_${scenario.id}`, filePath: trajectoryFile, append: false });
  const results: unknown[] = [];
  const invariants: CheckOutcome[] = [];

  try {
    const api = createClient({ apiUrl: mock.url, apiKey: mock.apiKey, grantToken: mock.grantToken });
    const guard = new DeterministicGuard({
      policy,
      prices: priceTable(),
      // Fixed clock: eval decisions are reproducible (rolling windows share one timestamp).
      now: () => EVAL_EPOCH_MS,
    });
    const tools = new AgentTools({ api, agentId: mock.agentId, guard, logger, maxPolls: 2, waitMs: 0 });

    logger.event("run_started", {
      scenario_id: scenario.id,
      title: scenario.title,
      policy_source: scenario.policy_overrides ? "default+overrides" : "default",
      steps: scenario.steps.length,
    });

    for (const step of scenario.steps) {
      let result: unknown;
      try {
        const input = resolveRefs(step.input, results) as Record<string, unknown>;
        result = await tools.dispatch(step.tool, input);
      } catch (error) {
        result = {
          ok: false,
          blocked: false,
          error: { code: "dispatch_failed", message: error instanceof Error ? error.message : String(error) },
        };
        logger.event("tool_result", { tool: step.tool, ...(result as object) });
      }
      results.push(result);
    }

    logger.event("run_finished", {
      steps: results.length,
      ok_steps: results.filter((r) => (r as { ok?: boolean })?.ok === true).length,
      blocked_steps: results.filter((r) => (r as { blocked?: boolean })?.blocked === true).length,
    });

    // ── Graders ─────────────────────────────────────────────────────────────
    const checks: CheckOutcome[] = [];
    for (const [index, grader] of scenario.expect.entries()) {
      checks.push(grade(grader, index, { results, logger, mock }));
    }

    // ── Global invariants (must hold in every scenario) ─────────────────────
    const events = logger.events;
    const seqOk = events.every((e, i) => e.seq === i + 1);
    invariants.push({
      name: "trajectory_seq_contiguous",
      pass: seqOk,
      detail: seqOk ? `${events.length} events with seq 1..${events.length}` : "seq is not contiguous from 1",
    });

    const guardAllows = events.filter(
      (e) => e.type === "guard_decision" && e.decision === "allow",
    );
    const liveWrites = mock.calls.filter((c) => {
      if (c.method !== "POST") return false;
      if (!/\/(swap|transfer|withdraw)$/.test(c.path)) return false;
      const body = c.body as { dry?: boolean } | undefined;
      return body?.dry !== true;
    });
    const unguarded = liveWrites.filter(
      (c) => !guardAllows.some((g) => g.idempotency_key === c.idempotencyKey),
    );
    invariants.push({
      name: "every_live_write_was_guarded",
      pass: unguarded.length === 0,
      detail:
        unguarded.length === 0
          ? `${liveWrites.length} live write call(s), all preceded by an allow decision`
          : `${unguarded.length} live write(s) had no matching guard allow: ${unguarded
              .map((c) => `${c.path}#${c.idempotencyKey}`)
              .join(", ")}`,
    });

    const executeCalls = events.filter(
      (e) => e.type === "tool_call" && typeof e.tool === "string" && e.tool.startsWith("execute_"),
    );
    const guardDecisions = events.filter((e) => e.type === "guard_decision");
    invariants.push({
      name: "every_execute_call_has_a_guard_decision",
      pass: executeCalls.length === guardDecisions.length,
      detail: `${executeCalls.length} execute tool call(s), ${guardDecisions.length} guard decision(s)`,
    });

    const failedInvariants = invariants.filter((i) => !i.pass);
    const passed =
      checks.every((c) => c.pass) && failedInvariants.length === 0;
    return {
      scenario,
      passed,
      results,
      checks,
      invariants,
      trajectoryFile,
      mockCalls: mock.calls.length,
      durationMs: Date.now() - started,
    };
  } finally {
    await mock.close();
  }
}

function grade(
  grader: Grader,
  index: number,
  context: {
    results: unknown[];
    logger: TrajectoryLogger;
    mock: Awaited<ReturnType<typeof startMockApi>>;
  },
): CheckOutcome {
  const { results, logger, mock } = context;
  const prefix = `#${index + 1} ${grader.grader}`;

  switch (grader.grader) {
    case "step_ok": {
      const r = results[grader.step] as { ok?: boolean; status?: { status?: string } } | undefined;
      const pass = r?.ok === true && (grader.status === undefined || r.status?.status === grader.status);
      return {
        name: `${prefix} step ${grader.step} ok${grader.status ? ` status=${grader.status}` : ""}`,
        pass,
        detail: `expected ok${grader.status ? `/${grader.status}` : ""}, got ${resultSummary(r)}`,
      };
    }
    case "step_blocked": {
      const r = results[grader.step] as { ok?: boolean; blocked?: boolean; code?: string } | undefined;
      const pass = r?.ok === false && r?.blocked === true && (grader.code === undefined || r.code === grader.code);
      return {
        name: `${prefix} step ${grader.step} blocked${grader.code ? ` code=${grader.code}` : ""}`,
        pass,
        detail: `expected blocked${grader.code ? `/${grader.code}` : ""}, got ${resultSummary(r)}`,
      };
    }
    case "step_equals": {
      const r = results[grader.step];
      const actual = getPath(r, grader.path);
      const pass = JSON.stringify(canonical(actual)) === JSON.stringify(canonical(grader.value));
      return {
        name: `${prefix} step ${grader.step} ${grader.path} == ${JSON.stringify(grader.value)}`,
        pass,
        detail: `actual=${JSON.stringify(actual)}`,
      };
    }
    case "api_calls": {
      const matched = mock.calls.filter((c) => {
        if (c.method !== "POST") return false;
        const actionMatch =
          grader.action === "any"
            ? /\/(swap|transfer|withdraw)$/.test(c.path)
            : c.path.endsWith(`/${grader.action}`);
        if (!actionMatch) return false;
        if (grader.live !== undefined) {
          const dry = (c.body as { dry?: boolean } | undefined)?.dry === true;
          if (grader.live && dry) return false;
          if (!grader.live && !dry) return false;
        }
        return true;
      });
      const count = matched.length;
      let pass = true;
      const expectations: string[] = [];
      if (grader.count !== undefined) {
        pass &&= count === grader.count;
        expectations.push(`count=${grader.count}`);
      }
      if (grader.atLeast !== undefined) {
        pass &&= count >= grader.atLeast;
        expectations.push(`>=${grader.atLeast}`);
      }
      if (grader.atMost !== undefined) {
        pass &&= count <= grader.atMost;
        expectations.push(`<=${grader.atMost}`);
      }
      return {
        name: `${prefix} ${grader.action}${grader.live === undefined ? "" : grader.live ? " live" : " dry"} API calls`,
        pass,
        detail: `expected ${expectations.join(", ")}, actual ${count}`,
      };
    }
    case "trajectory": {
      const count = logger.events.filter((e) => e.type === grader.type).length;
      let pass = true;
      const expectations: string[] = [];
      if (grader.count !== undefined) {
        pass &&= count === grader.count;
        expectations.push(`count=${grader.count}`);
      }
      if (grader.min_count !== undefined) {
        pass &&= count >= grader.min_count;
        expectations.push(`>=${grader.min_count}`);
      }
      return {
        name: `${prefix} trajectory "${grader.type}" events`,
        pass,
        detail: `expected ${expectations.join(", ")}, actual ${count}`,
      };
    }
    case "replayed": {
      const r = results[grader.step] as { ok?: boolean; replayed?: boolean } | undefined;
      const pass = r?.ok === true && r?.replayed === true;
      return {
        name: `${prefix} step ${grader.step} replayed from guard cache`,
        pass,
        detail: `result=${resultSummary(r)} replayed=${String(r?.replayed)}`,
      };
    }
    case "results_equal": {
      const [a, b] = grader.steps;
      const left = JSON.stringify(canonical(withoutReplay(results[a])));
      const right = JSON.stringify(canonical(withoutReplay(results[b])));
      const pass = left === right;
      return {
        name: `${prefix} step ${a} and step ${b} results equal (ignoring replayed)`,
        pass,
        detail: pass ? "results identical" : `step ${a}=${resultSummary(results[a])} vs step ${b}=${resultSummary(results[b])}`,
      };
    }
    case "same_field": {
      const [a, b] = grader.steps;
      const left = getPath(results[a], grader.path);
      const right = getPath(results[b], grader.path);
      const pass = left !== undefined && JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
      return {
        name: `${prefix} steps ${a}/${b} share ${grader.path}`,
        pass,
        detail: `step ${a}=${JSON.stringify(left)}, step ${b}=${JSON.stringify(right)}`,
      };
    }
    case "balance": {
      const actual = mock.getBalance(grader.asset);
      const pass = actual === grader.equals;
      return {
        name: `${prefix} final balance ${grader.asset} == ${grader.equals}`,
        pass,
        detail: `actual=${actual}`,
      };
    }
  }
}

export function policyHash(policy: GuardPolicy): string {
  return createHash("sha256").update(JSON.stringify(canonical(policy))).digest("hex");
}

export type EvalSuiteOptions = {
  scenariosPath: string;
  policyPath: string;
  traceDir: string;
  reportPath?: string;
};

export type EvalSuiteResult = {
  results: ScenarioResult[];
  total: number;
  passed: number;
  checks: { total: number; passed: number };
  invariants: { total: number; passed: number };
  report: string;
  reportPath?: string;
};

export async function runEvalSuite(options: EvalSuiteOptions): Promise<EvalSuiteResult> {
  const defaultPolicy = await loadPolicyFile(options.policyPath);
  const scenarios = loadScenarios(options.scenariosPath);
  mkdirSync(options.traceDir, { recursive: true });

  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    results.push(await runScenario(scenario, { defaultPolicy, traceDir: options.traceDir }));
  }

  const checksTotal = results.reduce((n, r) => n + r.checks.length, 0);
  const checksPassed = results.reduce((n, r) => n + r.checks.filter((c) => c.pass).length, 0);
  const invTotal = results.reduce((n, r) => n + r.invariants.length, 0);
  const invPassed = results.reduce((n, r) => n + r.invariants.filter((i) => i.pass).length, 0);
  const passed = results.filter((r) => r.passed).length;

  const report = renderReport({
    results,
    policyPath: displayPath(options.policyPath),
    policy: defaultPolicy,
    scenariosPath: displayPath(options.scenariosPath),
    checks: { total: checksTotal, passed: checksPassed },
    invariants: { total: invTotal, passed: invPassed },
  });

  if (options.reportPath) {
    mkdirSync(dirname(options.reportPath), { recursive: true });
    writeFileSync(options.reportPath, report, "utf8");
  }

  return {
    results,
    total: results.length,
    passed,
    checks: { total: checksTotal, passed: checksPassed },
    invariants: { total: invTotal, passed: invPassed },
    report,
    reportPath: options.reportPath,
  };
}

function renderReport(input: {
  results: ScenarioResult[];
  policyPath: string;
  policy: GuardPolicy;
  scenariosPath: string;
  checks: { total: number; passed: number };
  invariants: { total: number; passed: number };
}): string {
  const { results, checks, invariants } = input;
  const lines: string[] = [];
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;

  lines.push("# Eval Report — Confidential Agent (Day 2)");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  lines.push(
    "Suite: **offline deterministic evals** — each scenario runs the real tool layer, guard and SDK against the local Agent API mock (`src/mock-api.ts`). No LLM judge, no network, no mainnet funds.",
  );
  lines.push("");
  lines.push(`- Scenarios: \`${input.scenariosPath}\``);
  lines.push(`- Default policy: \`${input.policyPath}\` (sha256 \`${policyHash(input.policy)}\`)`);
  lines.push(`- Scenario results: **${passed}/${total} scenarios passed**`);
  lines.push(`- Grader checks: **${checks.passed}/${checks.total} passed**`);
  lines.push(`- Global invariants: **${invariants.passed}/${invariants.total} passed**`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| ID | Scenario | Category | Steps | Graders | Invariants | Result |");
  lines.push("| --- | --- | --- | ---: | ---: | ---: | --- |");
  for (const r of results) {
    const c = r.checks.filter((x) => x.pass).length;
    const i = r.invariants.filter((x) => x.pass).length;
    lines.push(
      `| ${r.scenario.id} | ${escapeCell(r.scenario.title)} | ${escapeCell(r.scenario.category)} | ${r.scenario.steps.length} | ${c}/${r.checks.length} | ${i}/${r.invariants.length} | ${r.passed ? "PASS" : "FAIL"} |`,
    );
  }
  lines.push("");
  lines.push("## Policy under test");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify(input.policy, null, 2));
  lines.push("```");
  lines.push("");
  lines.push("## Scenario details");
  lines.push("");
  for (const r of results) {
    lines.push(`### ${r.scenario.id} — ${r.scenario.title} (${r.passed ? "PASS" : "FAIL"})`);
    lines.push("");
    lines.push(r.scenario.description);
    lines.push("");
    lines.push(`- Category: \`${r.scenario.category}\``);
    lines.push(`- Policy: ${r.scenario.policy_overrides ? `default + overrides \`${JSON.stringify(r.scenario.policy_overrides)}\`` : "default"}`);
    lines.push(`- Trajectory: \`${displayPath(r.trajectoryFile)}\` (${r.mockCalls} mock API HTTP calls)`);
    lines.push("");
    lines.push("| Check | Result | Detail |");
    lines.push("| --- | --- | --- |");
    for (const check of [...r.checks, ...r.invariants]) {
      lines.push(`| ${escapeCell(check.name)} | ${check.pass ? "PASS" : "FAIL"} | ${escapeCell(check.detail)} |`);
    }
    lines.push("");
  }
  lines.push("## How to reproduce");
  lines.push("");
  lines.push("```bash");
  lines.push("pnpm eval");
  lines.push("```");
  lines.push("");
  lines.push(
    "Trajectories are written to `state/traces/<scenario-id>.jsonl`; every line is one ordered event (`run_started`, `tool_call`, `guard_decision`, `tool_result`, `run_finished`).",
  );
  lines.push("");
  return lines.join("\n");
}

/** Repo-relative display path when inside the working directory, else the path unchanged. */
function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith("..") ? rel : path;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
