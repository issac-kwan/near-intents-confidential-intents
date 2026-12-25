import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readTrajectory, redactValue, TrajectoryLogger } from "../src/trajectory.js";

describe("TrajectoryLogger", () => {
  it("writes ordered JSONL events with contiguous seq and readable timestamps", () => {
    const dir = mkdtempSync(join(tmpdir(), "trace-test-"));
    try {
      const file = join(dir, "run.jsonl");
      let clock = Date.parse("2026-12-25T00:00:00.000Z");
      const logger = new TrajectoryLogger({ runId: "run_test", filePath: file, now: () => new Date(clock++) });
      logger.event("run_started", { scenario: "T1" });
      logger.event("tool_call", { tool: "get_policy" });
      logger.event("tool_result", { tool: "get_policy", ok: true });
      logger.event("run_finished", {});

      const events = readTrajectory(file);
      expect(events.map((e) => e.type)).toEqual(["run_started", "tool_call", "tool_result", "run_finished"]);
      expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
      expect(events.every((e) => e.run_id === "run_test")).toBe(true);
      expect(events.every((e) => !Number.isNaN(Date.parse(e.ts)))).toBe(true);
      expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("redacts secrets recursively before logging", () => {
    const value = redactValue({
      api_key: "secret-1",
      nested: { grant_token: "ngt_secret", private_key: "ed25519:secret", asset_id: "nep141:usdc" },
      list: [{ authorization: "Bearer x" }, "plain"],
      idempotency_key: "keep-me-0001",
    });
    expect(value).toEqual({
      api_key: "[redacted]",
      nested: { grant_token: "[redacted]", private_key: "[redacted]", asset_id: "nep141:usdc" },
      list: [{ authorization: "[redacted]" }, "plain"],
      idempotency_key: "keep-me-0001",
    });

    const logger = new TrajectoryLogger({ runId: "run_redact", filePath: null });
    const event = logger.event("tool_call", { tool: "x", input: { api_key: "secret", grant_token: "ngt_x" } });
    expect(JSON.stringify(event)).not.toContain("secret");
    expect(event.ts).toBeTruthy();
  });

  it("keeps events in memory even without a file", () => {
    const logger = new TrajectoryLogger({ runId: "run_mem", filePath: null });
    logger.event("a");
    logger.event("b");
    expect(logger.events).toHaveLength(2);
    expect(logger.events[1]?.seq).toBe(2);
  });

  it("starts a fresh file when append is false (evals and the offline demo reuse file names)", () => {
    const dir = mkdtempSync(join(tmpdir(), "trace-append-test-"));
    try {
      const file = join(dir, "fixed.jsonl");
      const first = new TrajectoryLogger({ runId: "fixed", filePath: file, append: false });
      first.event("run_started", { n: 1 });
      first.event("run_finished", { n: 1 });
      const second = new TrajectoryLogger({ runId: "fixed", filePath: file, append: false });
      second.event("run_started", { n: 2 });
      second.event("run_finished", { n: 2 });
      const events = readTrajectory(file);
      expect(events).toHaveLength(2);
      expect(events[0]?.n).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
