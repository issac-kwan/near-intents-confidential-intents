import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Small local state store under AGENT_STATE_DIR (gitignored). Never commit secrets. */

export function statePath(stateDir: string, name: string): string {
  return join(stateDir, name);
}

export function writeState(stateDir: string, name: string, value: unknown): string {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  return path;
}

export function readState<T>(stateDir: string, name: string): T | null {
  try {
    return JSON.parse(readFileSync(join(stateDir, name), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export type SavedIntent = {
  correlation_id: string;
  type: string;
  agent_id: string;
  expires_at: string;
  saved_at: string;
};

export type SavedGrant = {
  agent_id: string;
  grant_id: string;
  token: string;
  label: string;
  expires_at: string;
  saved_at: string;
};

export type SavedAgent = {
  agent_id: string;
  correlation_id: string;
  owner_account_id: string;
  name: string;
  policy_path: string;
  saved_at: string;
};

export function saveGeneratedIntent(stateDir: string, generated: { correlation_id: string; type: string; agent_id: string; expires_at: string }): string {
  const path = join(stateDir, "intents", `${generated.correlation_id}.intent.json`);
  mkdirSync(join(stateDir, "intents"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(generated, null, 2)}\n`, { mode: 0o600, flag: "w" });
  return path;
}
