import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { KeyPair } from "near-api-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSETS } from "../src/assets.js";
import { startMockApi, type MockApi } from "../src/mock-api.js";
import { loadPolicyFile } from "../src/policy.js";

const execFileAsync = promisify(execFile);
const TSX_CLI = join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const USDC = ASSETS.usdcBase.asset_id;

let mock: MockApi;
let stateDir: string;
let traceDir: string;
let ownerKey: string;

/** Extracts the first complete JSON object from script stdout (which may have trailing prose). */
function firstJsonObject(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error(`No JSON object in output: ${stdout}`);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < stdout.length; i += 1) {
    const ch = stdout[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(stdout.slice(start, i + 1)) as Record<string, unknown>;
    }
  }
  throw new Error("Unterminated JSON object in output");
}

/** Runs a Day 1 script under Node 24 against the mock API. */
async function runScript(script: string, args: string[] = [], extraEnv: Record<string, string> = {}) {
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [TSX_CLI, "--env-file-if-exists=.env", script, ...args],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NEAR_INTENTS_AGENT_API_KEY: mock.apiKey,
        NEAR_INTENTS_AGENT_API_URL: mock.url,
        AGENT_ID: mock.agentId,
        AGENT_GRANT_TOKEN: mock.grantToken,
        AGENT_OWNER_ACCOUNT_ID: "owner.testnet",
        AGENT_OWNER_PRIVATE_KEY: ownerKey,
        AGENT_STATE_DIR: stateDir,
        TRACE_DIR: traceDir,
        AGENT_POLICY_PATH: "config/policy.json",
        AGENT_ORIGIN_ASSET: USDC,
        AGENT_DESTINATION_ASSET: ASSETS.usdtBsc.asset_id,
        AGENT_AMOUNT: "1000000",
        ...extraEnv,
      },
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  return { stdout, stderr };
}

beforeAll(async () => {
  ownerKey = KeyPair.fromRandom("ed25519").toString();
  const policy = await loadPolicyFile("config/policy.json");
  mock = await startMockApi({ policy, balances: { [USDC]: "10000000" } });
  stateDir = mkdtempSync(join(tmpdir(), "agent-scripts-state-"));
  traceDir = mkdtempSync(join(tmpdir(), "agent-scripts-traces-"));
});

afterAll(async () => {
  await mock.close();
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(traceDir, { recursive: true, force: true });
});

describe("Day 1 scripts against the local mock API", () => {
  it("00-check validates network, token list (BSC assets found) and policy", async () => {
    const { stdout } = await runScript("scripts/00-check.ts");
    expect(stdout).toContain("Whoami:");
    expect(stdout).toContain("mock-tenant");
    expect(stdout).toMatch(/FOUND\s+nep141:bnb-0x55d398326f99059ff775485246999027b3197955\.omdep\.near/);
    expect(stdout).toMatch(/FOUND\s+nep141:bnb\.omdep\.near/);
    expect(stdout).toContain("policy validation: OK");
    expect(stdout).toContain("policy notes (allowed, informational):");
    expect(stdout).toContain('policy.destinations.mode is "only" with an empty list');
  });

  it("refuses owner-intent writes unless AGENT_ALLOW_WRITES=true", async () => {
    await expect(runScript("scripts/02-issue-grant.ts")).rejects.toThrow(/AGENT_ALLOW_WRITES=true/);
  });

  it("02-issue-grant signs only the credential commitment; the raw token never reaches the API", async () => {
    const { stdout } = await runScript("scripts/02-issue-grant.ts", [], { AGENT_ALLOW_WRITES: "true" });
    const out = firstJsonObject(stdout) as Record<string, string>;
    expect(out.grant_id).toBeTruthy();
    expect(out.token_shown_once).toMatch(/^ngt_[A-Za-z0-9_-]{43}$/);
    const saved = JSON.parse(readFileSync(join(stateDir, "grant.json"), "utf8")) as { token: string };
    expect(saved.token).toBe(out.token_shown_once);
    // generate-intent / submit-intent never carried the token string.
    expect(JSON.stringify(mock.calls)).not.toContain(out.token_shown_once);
  });

  it("03-fund creates a one-time deposit address with the same key when retried", async () => {
    const first = await runScript("scripts/03-fund.ts", [], { AGENT_ALLOW_WRITES: "true" });
    const second = await runScript("scripts/03-fund.ts", [], { AGENT_ALLOW_WRITES: "true" });
    const a = firstJsonObject(first.stdout);
    const b = firstJsonObject(second.stdout);
    expect(String(a.deposit_address)).toMatch(/^0xmock/);
    expect(b.deposit_address).toBe(a.deposit_address);
    expect(b.correlation_id).toBe(a.correlation_id);
    expect(a.status).toBe("PENDING_DEPOSIT");
  });

  it("04-quote returns a dry quote with no policy warnings", async () => {
    const { stdout } = await runScript("scripts/04-quote.ts");
    expect(stdout).toContain('"amount_in": "1000000"');
    expect(stdout).toContain("No policy warnings");
    expect(mock.getBalance(USDC)).toBe("10000000");
  });

  it("refuses a live swap unless AGENT_EXECUTE=true", async () => {
    await expect(runScript("scripts/05-swap.ts")).rejects.toThrow(/AGENT_EXECUTE=true/);
  });

  it("05-swap runs through the guard and settles one live swap", async () => {
    const swapsBefore = mock.agentCalls("swap", { liveOnly: true }).length;
    const { stdout } = await runScript("scripts/05-swap.ts", [], { AGENT_EXECUTE: "true" });
    expect(stdout).toContain('"status": "SUCCESS"');
    expect(stdout).toContain('"ok": true');
    expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(swapsBefore + 1);
    expect(mock.getBalance(USDC)).toBe("9000000");
    const last = JSON.parse(readFileSync(join(stateDir, "last-swap.json"), "utf8")) as {
      trace_file: string;
      result: { status: { correlation_id: string } };
    };
    const trace = readFileSync(last.trace_file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; decision?: string });
    expect(trace.map((e) => e.type)).toEqual(["run_started", "tool_call", "guard_decision", "tool_result", "run_finished"]);
    expect(trace[2]?.decision).toBe("allow");

    const status = await runScript("scripts/07-status.ts", [last.result.status.correlation_id]);
    expect(status.stdout).toContain('"status": "SUCCESS"');
  });

  it("06-inspect prints agent, policy usage, balances and grants", async () => {
    const { stdout } = await runScript("scripts/06-inspect.ts");
    const view = JSON.parse(stdout) as {
      agent: { id: string; status: string };
      policy: { status: string; revision: number };
      balances: Array<{ asset_id: string; balance_raw: string }>;
      grants: unknown[];
    };
    expect(view.agent.id).toBe(mock.agentId);
    expect(view.agent.status).toBe("ACTIVE");
    expect(view.policy.status).toBe("APPLIED");
    expect(view.policy.revision).toBe(1);
    expect(view.balances.find((b) => b.asset_id === USDC)?.balance_raw).toBe("9000000");
    expect(view.grants.length).toBeGreaterThan(0);
  });
});

describe("d1:new-owner", () => {
  it("generates a dedicated ed25519 owner key, writes .env (0600), and never prints the private key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-owner-"));
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "NEAR_INTENTS_AGENT_API_KEY=dummy\nAGENT_OWNER_ACCOUNT_ID=\nAGENT_OWNER_PRIVATE_KEY=\n");
    const run = () =>
      execFileAsync(process.execPath, [TSX_CLI, "scripts/00-new-owner.ts", "--env-file", envFile, "--no-rpc"], {
        cwd: process.cwd(),
        env: process.env,
      });
    try {
      const { stdout } = await run();
      const content = readFileSync(envFile, "utf8");
      const secret = content.match(/^AGENT_OWNER_PRIVATE_KEY=(ed25519:.+)$/m)?.[1];
      const account = content.match(/^AGENT_OWNER_ACCOUNT_ID=([0-9a-f]{64})$/m)?.[1];
      expect(secret).toBeTruthy();
      expect(account).toBeTruthy();
      expect(stdout).toContain(account!);
      expect(stdout).not.toContain(secret!);
      expect(stdout).not.toContain(secret!.slice("ed25519:".length));
      const keyPair = KeyPair.fromString(secret! as Parameters<typeof KeyPair.fromString>[0]);
      expect(account).toBe(Buffer.from(keyPair.getPublicKey().data).toString("hex"));
      expect(statSync(envFile).mode & 0o777).toBe(0o600);

      await expect(run()).rejects.toThrow(/already has owner credentials/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
