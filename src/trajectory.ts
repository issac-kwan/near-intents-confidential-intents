import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * JSONL trajectory logging.
 *
 * Every agent run emits an ordered stream of events (ts, run_id, seq, type, payload...):
 * `run_started`, `tool_call`, `guard_decision`, `tool_result`, `run_finished`, `error`.
 * Secrets are redacted recursively before anything is written. Each line is one self-contained
 * JSON object so the trajectory can be replayed by the eval harness or a future dashboard.
 */

const SECRET_KEY_RE = /(private|secret|password|authorization|api[_-]?key|grant[_-]?token|access[_-]?token)/i;

export type TrajectoryEvent = {
  ts: string;
  run_id: string;
  seq: number;
  type: string;
  [key: string]: unknown;
};

export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, seen));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY_RE.test(key) ? "[redacted]" : redactValue(v, seen);
  }
  return out;
}

export function newRunId(): string {
  return `run_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
}

export class TrajectoryLogger {
  readonly runId: string;
  readonly filePath: string | null;
  readonly events: TrajectoryEvent[] = [];
  private seq = 0;
  private now: () => Date;

  constructor(options: { runId?: string; filePath?: string | null; now?: () => Date; append?: boolean } = {}) {
    this.runId = options.runId ?? newRunId();
    this.filePath = options.filePath ?? null;
    this.now = options.now ?? (() => new Date());
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true });
      // Runs that reuse a fixed file name (evals, offline demo) start a fresh trajectory.
      if (options.append === false) writeFileSync(this.filePath, "", "utf8");
    }
  }

  event(type: string, data: Record<string, unknown> = {}): TrajectoryEvent {
    this.seq += 1;
    const entry: TrajectoryEvent = {
      ...(redactValue(data) as Record<string, unknown>),
      ts: this.now().toISOString(),
      run_id: this.runId,
      seq: this.seq,
      type,
    };
    this.events.push(entry);
    if (this.filePath) appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf8");
    return entry;
  }
}

/** Reads a JSONL trajectory file back into typed events. */
export function readTrajectory(filePath: string): TrajectoryEvent[] {
  const raw = readFileSync(filePath, "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, i) => {
      try {
        return JSON.parse(line) as TrajectoryEvent;
      } catch (error) {
        throw new Error(`Invalid trajectory JSON at line ${i + 1} of ${filePath}: ${(error as Error).message}`);
      }
    });
}
