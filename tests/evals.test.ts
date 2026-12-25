import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadScenarios,
  parseScenarios,
  resolveRefs,
  runEvalSuite,
  runScenario,
} from "../src/evals.js";
import { loadPolicyFile } from "../src/policy.js";

const defaultPolicy = await loadPolicyFile("config/policy.json");

describe("eval scenarios", () => {
  it("defines exactly 10 unique, valid scenarios by default", () => {
    const scenarios = loadScenarios("evals/scenarios.jsonl");
    expect(scenarios).toHaveLength(10);
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(10);
    expect(scenarios.every((s) => s.expect.length > 0)).toBe(true);
    expect(scenarios.map((s) => s.category)).toEqual(
      expect.arrayContaining(["happy_path", "policy_guard", "idempotency", "budget", "failure_recovery", "fail_closed"]),
    );
  });

  it("rejects malformed or duplicate scenario definitions with a line number", () => {
    expect(() => parseScenarios("{not json}\n")).toThrow(/line 1/);
    expect(() =>
      parseScenarios(JSON.stringify({ id: "bad", title: "x", category: "c", description: "d", steps: [], expect: [] })),
    ).toThrow(/Invalid scenario on line 1/);
    const one = JSON.parse(readFileSync("evals/scenarios.jsonl", "utf8").split("\n")[0] ?? "{}");
    expect(() => parseScenarios(`${JSON.stringify(one)}\n${JSON.stringify(one)}\n`)).toThrow(/Duplicate scenario id/);
  });

  it("resolves $ref inputs from earlier step results", () => {
    const results = [{ ok: true, status: { correlation_id: "cor_1", status: "UNCERTAIN" } }];
    expect(resolveRefs("$ref:0.status.correlation_id", results)).toBe("cor_1");
    expect(resolveRefs({ a: "$ref:0.status.status", b: ["x", "$ref:0.ok"] }, results)).toEqual({
      a: "UNCERTAIN",
      b: ["x", true],
    });
    expect(() => resolveRefs("$ref:5.ok", results)).toThrow(/Invalid \$ref/);
  });

  it("runs a single scenario end-to-end and writes a secret-free JSONL trajectory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-trace-"));
    try {
      const scenario = loadScenarios("evals/scenarios.jsonl").find((s) => s.id === "S01");
      if (!scenario) throw new Error("S01 missing");
      const result = await runScenario(scenario, { defaultPolicy, traceDir: dir });
      expect(result.passed).toBe(true);
      expect(result.checks.every((c) => c.pass)).toBe(true);
      expect(result.invariants.every((i) => i.pass)).toBe(true);
      expect(result.trajectoryFile).toBe(join(dir, "S01.jsonl"));
      const events = readFileSync(result.trajectoryFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; seq: number });
      expect(events[0]).toMatchObject({ type: "run_started", seq: 1 });
      expect(events.at(-1)).toMatchObject({ type: "run_finished" });
      expect(events.some((e) => e.type === "guard_decision")).toBe(true);
      expect(readFileSync(result.trajectoryFile, "utf8")).not.toMatch(/private_key|grant_token|api_key/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes the whole suite deterministically (run twice gives identical pass counts)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-suite-"));
    try {
      const args = {
        scenariosPath: "evals/scenarios.jsonl",
        policyPath: "config/policy.json",
        traceDir: dir,
      };
      const first = await runEvalSuite(args);
      const second = await runEvalSuite(args);
      expect(first.total).toBe(10);
      expect(first.passed).toBe(10);
      expect(first.checks.passed).toBe(first.checks.total);
      expect(first.invariants.passed).toBe(first.invariants.total);
      expect(second.passed).toBe(first.passed);
      expect(second.checks).toEqual(first.checks);
      expect(first.report).toContain("# Eval Report");
      expect(first.report).toContain("10/10 scenarios passed");
      expect(first.report).not.toContain("undefined");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
