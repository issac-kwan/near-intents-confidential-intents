import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

/**
 * Persistent state of the deterministic guard:
 * - idempotency records: one per Idempotency-Key (request fingerprint, decision, cached result)
 * - usage ledger: timestamped money actions used for local rolling-window caps and budgets
 *
 * Written atomically (temp file + fsync + rename) under an exclusive lock file before a live
 * request is dispatched, so a crash cannot turn a dispatched action into an unknown key that
 * could be spent twice under a new key. Concurrent guard instances sharing a state file
 * serialize their read-modify-write cycles through the lock and reload state from disk, so the
 * idempotency ledger stays consistent across processes as well.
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

export type GuardStateLockOptions = {
  /** How long to wait for a fresh lock held by another process before failing closed. */
  timeoutMs?: number;
  /** Poll interval while waiting for the lock. */
  retryMs?: number;
  /** A lock file older than this is considered abandoned (crashed process) and reclaimed. */
  staleMs?: number;
};

const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_RETRY_MS = 10;
const DEFAULT_LOCK_STALE_MS = 30_000;

const lockedPaths = new Set<string>();
let tempCounter = 0;

function sleepSync(ms: number): void {
  // Synchronous sleep without a dependency; guard operations are short and single-threaded.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Run `fn` while holding an exclusive advisory lock for the guard state at `path`. */
export function withGuardStateLock<T>(
  path: string,
  fn: () => T,
  options: GuardStateLockOptions = {},
): T {
  const lockPath = `${path}.lock`;
  if (lockedPaths.has(lockPath)) return fn();

  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const retryMs = options.retryMs ?? DEFAULT_LOCK_RETRY_MS;
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS;

  mkdirSync(dirname(path), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        // If we opened the lock file but failed to write metadata, clean up our own lock.
        throw error;
      }
      // Reclaim an abandoned lock from a crashed process.
      try {
        const info = statSync(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch (statError) {
        if (errorCode(statError) === "ENOENT") continue;
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`Guard state file ${path} is locked by another process`);
      }
      sleepSync(retryMs);
    }
  }

  lockedPaths.add(lockPath);
  try {
    return fn();
  } finally {
    lockedPaths.delete(lockPath);
    try {
      unlinkSync(lockPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
}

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
  withGuardStateLock(path, () => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${++tempCounter}.tmp`;
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`);
      fsyncSync(fd);
    } catch (error) {
      closeSync(fd);
      try {
        unlinkSync(tmp);
      } catch {
        // Best-effort cleanup of our own temp file.
      }
      throw error;
    }
    closeSync(fd);
    try {
      renameSync(tmp, path);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // Best-effort cleanup of our own temp file.
      }
      throw error;
    }
    // Best-effort directory fsync so the rename is durable where supported.
    try {
      const dirFd = openSync(dirname(path), "r");
      try {
        fsyncSync(dirFd);
      } catch (error) {
        const code = errorCode(error);
        if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM") throw error;
      } finally {
        closeSync(dirFd);
      }
    } catch (error) {
      const code = errorCode(error);
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM" && code !== "ENOENT") throw error;
    }
  });
}
