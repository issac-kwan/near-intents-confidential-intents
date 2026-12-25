import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Persistent state of the deterministic guard:
 * - idempotency records: one per Idempotency-Key (request fingerprint, decision, cached result)
 * - usage ledger: timestamped money actions used for local rolling-window caps and budgets
 *
 * Written atomically (temp file + rename) before a live request is dispatched, so a crash cannot
 * turn a dispatched action into an unknown key that could be spent twice under a new key.
 */

export type GuardUsageRecord = {
  at: number;
  kind: "asset" | "usd" | "action";
  action: string;
  asset?: string;
  /** Atomic units for kind "asset". */
  amount?: string;
  /** USD value scaled by 10^8 for kind "usd". */
  usd?: string;
};

export type GuardIdemRecord = {
  fingerprint: string;
  decision: "allow" | "deny";
  code?: string;
  reason?: string;
  createdAt: number;
  /** The tool result returned for an allowed action (set after dispatch/polling finishes). */
  result?: unknown;
};

export type GuardState = {
  version: 1;
  idempotency: Record<string, GuardIdemRecord>;
  usage: GuardUsageRecord[];
};

export function emptyGuardState(): GuardState {
  return { version: 1, idempotency: {}, usage: [] };
}

export function loadGuardState(path: string): GuardState {
  if (!existsSync(path)) return emptyGuardState();
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Guard state file ${path} is corrupted: ${(error as Error).message}`);
  }
  const state = parsed as Partial<GuardState>;
  if (state.version !== 1 || typeof state.idempotency !== "object" || !Array.isArray(state.usage)) {
    throw new Error(`Guard state file ${path} has an unsupported shape`);
  }
  return state as GuardState;
}

export function saveGuardState(path: string, state: GuardState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
