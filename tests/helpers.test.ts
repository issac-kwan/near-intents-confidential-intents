import { describe, expect, it } from "vitest";
import { fromAtomic, isAtomicAmount, parseDecimal, toAtomic, usdValueScaled } from "../src/amount.js";
import { createClient, grantClient, ownerClient } from "../src/client.js";
import { parseEnv, redactSecrets, requireExecute, requireWrites, required } from "../src/env.js";
import { parsePolicy, policyProblems, policyWarnings } from "../src/policy.js";

const basePolicy = {
  frozen: false,
  actions: ["swap"],
  confidential: true,
  owner_approval: false,
  assets: ["a"],
  limits: {},
  max_actions_per_hour: null,
  destinations: { mode: "only", list: [] },
  budget: { daily_usd: "5", weekly_usd: null, monthly_usd: null },
  timelock_ms: 0,
};

describe("amount helpers", () => {
  it("converts exact decimal strings to atomic units and back", () => {
    expect(toAtomic("1", 6)).toBe("1000000");
    expect(toAtomic("1.5", 6)).toBe("1500000");
    expect(toAtomic("0.000001", 6)).toBe("1");
    expect(toAtomic("123.456789123", 6)).toBe("123456789"); // truncates extra precision, no float rounding
    expect(fromAtomic("1500000", 6)).toBe("1.5");
    expect(fromAtomic("1", 18)).toBe("0.000000000000000001");
    expect(fromAtomic("0", 18)).toBe("0");
    expect(() => toAtomic("1e6", 6)).toThrow(/non-negative decimal/);
    expect(() => toAtomic("-1", 6)).toThrow(/non-negative decimal/);
  });

  it("validates atomic amounts canonically and computes floored USD values", () => {
    for (const bad of ["0", "-1", "1.5", "01", "", " 1", "1e6", "abc", null]) {
      expect(isAtomicAmount(bad)).toBe(false);
    }
    for (const good of ["1", "1000000", "999999999999999999999"]) {
      expect(isAtomicAmount(good)).toBe(true);
    }
    expect(usdValueScaled("2000000", 6, "0.999736")).toBe(199947200n);
    expect(usdValueScaled("10000000000000000", 18, "474.45")).toBe(474450000n); // 0.01 BNB = $4.7445
    expect(parseDecimal("0.5", 8)).toBe(50000000n);
  });
});

describe("environment validation (fail closed)", () => {
  it("uses safe defaults: writes and execution are off, mainnet endpoint", () => {
    const env = parseEnv({});
    expect(env.NEAR_INTENTS_AGENT_API_URL).toBe("https://api.agentsonintents.com");
    expect(env.AGENT_ALLOW_WRITES).toBe(false);
    expect(env.AGENT_EXECUTE).toBe(false);
    expect(env.AGENT_AMOUNT).toBe("1000000");
    expect(env.AGENT_DEPOSIT_AMOUNT).toBe("150000");
    expect(env.AGENT_STATE_DIR).toBe("state");
    expect(() => requireWrites(env, "create an agent")).toThrow(/AGENT_ALLOW_WRITES=true/);
    expect(() => requireExecute(env, "swap")).toThrow(/AGENT_EXECUTE=true/);
  });

  it("rejects invalid switches/URLs and treats empty strings as unset", () => {
    expect(() => parseEnv({ AGENT_EXECUTE: "yes" })).toThrow(/Invalid environment/);
    expect(() => parseEnv({ NEAR_INTENTS_AGENT_API_URL: "not a url" })).toThrow(/Invalid environment/);
    expect(() => parseEnv({ NEAR_INTENTS_AGENT_API_URL: "http://evil.example" })).toThrow(/must be HTTPS/);
    const env = parseEnv({ AGENT_ID: "", AGENT_ALLOW_WRITES: "true", AGENT_EXECUTE: "true" });
    expect(env.AGENT_ID).toBeUndefined();
    expect(env.AGENT_ALLOW_WRITES).toBe(true);
    expect(env.AGENT_EXECUTE).toBe(true);
    expect(() => required(env.AGENT_ID, "AGENT_ID")).toThrow(/AGENT_ID is required/);
    expect(required("x", "X")).toBe("x");
  });

  it("redacts known secret values from logs", () => {
    const out = redactSecrets("token=ngt_abc123 key=secret", ["ngt_abc123", "secret", undefined, "tiny"]);
    expect(out).toBe("token=[redacted] key=[redacted]");
    expect(redactSecrets("abc", ["abc"])).toBe("abc"); // too short to safely replace
  });
});

describe("policy-as-code schema", () => {
  it("parses the canonical policy file shape", () => {
    const parsed = parsePolicy(basePolicy);
    expect(parsed.confidential).toBe(true);
    expect(parsed.budget.daily_usd).toBe("5");
    expect(parsed.destinations).toEqual({ mode: "only", list: [] });
  });

  it("rejects unknown keys, non-integer limits and invalid limits/budget values", () => {
    expect(() => parsePolicy({ ...basePolicy, unexpected: true })).toThrow(/Unrecognized key/);
    expect(() => parsePolicy({ ...basePolicy, limits: { per_transaction: { a: "1.5" } } })).toThrow(/Invalid policy/);
    expect(() => parsePolicy({ ...basePolicy, limits: { per_transaction: { a: "-1" } } })).toThrow(/Invalid policy/);
    expect(() => parsePolicy({ ...basePolicy, budget: { ...basePolicy.budget, daily_usd: "5.00x" } })).toThrow(/Invalid policy/);
    expect(() => parsePolicy({ ...basePolicy, timelock_ms: -1 })).toThrow(/Invalid policy/);
    expect(() =>
      parsePolicy({ ...basePolicy, destinations: { mode: "only", list: [{ action: "transfer", address: "x", confidential: false }] } }),
    ).not.toThrow();
  });

  it("separates hard problems from non-blocking notes", () => {
    const valid = parsePolicy({ ...basePolicy });
    expect(policyProblems(valid)).toEqual([]);
    expect(policyWarnings(valid)).toEqual([
      'policy.destinations.mode is "only" with an empty list: transfers and withdrawals can never pass',
    ]);
    const invalid = parsePolicy({
      ...basePolicy,
      frozen: true,
      confidential: false,
      destinations: { mode: "only", list: [{ action: "transfer", address: "x.near", confidential: false }] },
    });
    expect(policyProblems(invalid)).toEqual([
      "policy.confidential must be true for a confidential account",
      "transfer destination x.near must be confidential: true",
    ]);
    expect(policyWarnings(invalid)).toEqual([
      'policy.frozen is true: every money action is denied',
    ]);
  });
});

describe("SDK client factory", () => {
  it("requires an API key and accepts localhost HTTP or HTTPS base URLs", () => {
    expect(() => createClient({})).toThrow(/NEAR_INTENTS_AGENT_API_KEY is required/);
    const local = createClient({ apiUrl: "http://127.0.0.1:8123", apiKey: "k" });
    expect(local).toBeTruthy();
    const remote = createClient({ apiUrl: "https://api.agentsonintents.com", apiKey: "k" });
    expect(remote).toBeTruthy();
    expect(() => createClient({ apiUrl: "http://evil.example", apiKey: "k" })).toThrow(/must use HTTPS/);
  });

  it("adds the API key to every request and the grant token to delegated money actions", async () => {
    const seen: Array<Record<string, string>> = [];
    const mockFetch = async (_url: unknown, init?: RequestInit) => {
      seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
      return new Response(
        JSON.stringify({ errors: [{ status: "400", code: "bad_request", layer: "request", title: "bad_request", detail: "expected in test" }] }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    };
    const token = "ngt_" + "a".repeat(43);
    const client = createClient({ apiUrl: "http://127.0.0.1:9", apiKey: "test-key", grantToken: token, fetch: mockFetch as never });
    await expect(client.whoami()).rejects.toBeTruthy();
    await expect(
      client.swap("agent_1", { origin_asset: "a", destination_asset: "b", amount: "1" }, { idempotencyKey: "test-key-0001" }),
    ).rejects.toBeTruthy();
    expect(seen[0]?.["x-api-key"]).toBe("test-key");
    expect(seen[0]?.["x-grant-token"]).toBeUndefined();
    expect(seen[1]?.["x-api-key"]).toBe("test-key");
    expect(seen[1]?.["x-grant-token"]).toBe(token);
    expect(seen[1]?.["idempotency-key"]).toBe("test-key-0001");
  });

  it("ownerClient and grantClient enforce their required env values", () => {
    const env = parseEnv({ NEAR_INTENTS_AGENT_API_KEY: "k", AGENT_GRANT_TOKEN: "ngt_" + "b".repeat(43) });
    expect(ownerClient(env)).toBeTruthy();
    expect(grantClient(env)).toBeTruthy();
    expect(() => ownerClient(parseEnv({}))).toThrow(/NEAR_INTENTS_AGENT_API_KEY is required/);
    expect(() => grantClient(parseEnv({ NEAR_INTENTS_AGENT_API_KEY: "k" }))).toThrow(/AGENT_GRANT_TOKEN is required/);
  });
});
