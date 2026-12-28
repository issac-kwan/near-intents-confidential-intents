import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASSETS, priceTable } from "../src/assets.js";
import { DeterministicGuard, type MoneyAction } from "../src/guard.js";
import { loadGuardState } from "../src/guard-state.js";
import { loadPolicyFile, type GuardPolicy } from "../src/policy.js";

const USDC = ASSETS.usdcBase.asset_id;
const USDT = ASSETS.usdtBsc.asset_id;
const BNB = ASSETS.bnbBsc.asset_id;
const WETH = ASSETS.wethBase.asset_id;
const T0 = Date.parse("2026-12-25T00:00:00.000Z");

const basePolicy = await loadPolicyFile("config/policy.json");

function policy(patch: Partial<GuardPolicy> = {}): GuardPolicy {
  return { ...structuredClone(basePolicy), ...patch };
}

function guard(patch: Partial<GuardPolicy> = {}, extra: { prices?: ReturnType<typeof priceTable>; statePath?: string; now?: () => number } = {}) {
  return new DeterministicGuard({
    policy: policy(patch),
    prices: extra.prices ?? priceTable(),
    now: extra.now ?? (() => T0),
    ...(extra.statePath ? { statePath: extra.statePath } : {}),
  });
}

function swap(amount: string, key: string, origin: string = USDC, destination: string = USDT): MoneyAction {
  return { action: "swap", idempotency_key: key, origin_asset: origin, destination_asset: destination, amount };
}

describe("DeterministicGuard — policy allow/deny", () => {
  it("allows a valid swap and then enforces the daily USD budget", () => {
    const g = guard();
    expect(g.authorize(swap("2000000", "k-swap-0001"))).toMatchObject({ decision: "allow", replay: false });
    expect(g.authorize(swap("2000000", "k-swap-0002"))).toMatchObject({ decision: "allow", replay: false });
    const third = g.authorize(swap("2000000", "k-swap-0003"));
    expect(third).toMatchObject({ decision: "deny", code: "daily_budget_exceeded" });
  });

  it("refuses everything when the policy is frozen", () => {
    const g = guard({ frozen: true });
    expect(g.authorize(swap("1000000", "k-frozen-0001"))).toMatchObject({ decision: "deny", code: "agent_frozen" });
  });

  it("refuses actions not listed in policy.actions", () => {
    const g = guard({ actions: ["swap"] });
    const result = g.authorize({
      action: "transfer",
      idempotency_key: "k-action-0001",
      asset: USDC,
      amount: "1000000",
      recipient: "treasury.near",
    });
    expect(result).toMatchObject({ decision: "deny", code: "action_not_allowed" });
  });

  it("rejects malformed amounts and missing fields (fail closed)", () => {
    const g = guard();
    for (const [i, amount] of ["0", "-5", "1.5", "01", "", "1e6", " 1"].entries()) {
      expect(g.authorize(swap(amount, `k-amount-000${i}`))).toMatchObject({ decision: "deny", code: "invalid_amount" });
    }
    expect(
      g.authorize({ action: "swap", idempotency_key: "k-missing-0001", origin_asset: "", destination_asset: USDT, amount: "1" }),
    ).toMatchObject({ decision: "deny", code: "invalid_request" });
    expect(g.authorize(swap("1000000", "k-same-0001", USDC, USDC))).toMatchObject({
      decision: "deny",
      code: "invalid_request",
    });
  });

  it("refuses an origin asset outside the allowlist but allows buying an unlisted destination asset", () => {
    const g = guard();
    expect(g.authorize(swap("1", "k-unlisted-0001", WETH, USDT))).toMatchObject({
      decision: "deny",
      code: "asset_not_allowed",
    });
    // Swapping USDC -> WETH is allowed: only the asset being sold must be allowlisted.
    const buy = g.authorize(swap("1000000", "k-buy-unlisted-01", USDC, WETH));
    expect(buy).toMatchObject({ decision: "allow" });
  });

  it("enforces per_transaction inclusively at the cap", () => {
    const g = guard();
    expect(g.authorize(swap("2000001", "k-pertx-0001"))).toMatchObject({
      decision: "deny",
      code: "per_transaction_limit_exceeded",
    });
    expect(g.authorize(swap("2000000", "k-pertx-0002"))).toMatchObject({ decision: "allow" });
  });

  it("enforces hourly, daily and monthly per-asset limits with rolling windows", () => {
    const hourly = guard({ limits: { hourly: { [USDC]: "1500000" } } });
    expect(hourly.authorize(swap("1000000", "k-hourly-0001"))).toMatchObject({ decision: "allow" });
    expect(hourly.authorize(swap("600000", "k-hourly-0002"))).toMatchObject({
      decision: "deny",
      code: "hourly_limit_exceeded",
    });

    const daily = guard({ limits: { daily: { [USDC]: "1500000" } } });
    expect(daily.authorize(swap("1000000", "k-daily-0001"))).toMatchObject({ decision: "allow" });
    expect(daily.authorize(swap("600000", "k-daily-0002"))).toMatchObject({ decision: "deny", code: "daily_limit_exceeded" });

    const monthly = guard({ limits: { monthly: { [USDC]: "1500000" } } });
    expect(monthly.authorize(swap("1000000", "k-monthly-0001"))).toMatchObject({ decision: "allow" });
    expect(monthly.authorize(swap("600000", "k-monthly-0002"))).toMatchObject({
      decision: "deny",
      code: "monthly_limit_exceeded",
    });

    // After the hourly window passes, the same guard allows again.
    let now = T0;
    const rolling = guard({ limits: { hourly: { [USDC]: "1500000" } } }, { now: () => now });
    expect(rolling.authorize(swap("1000000", "k-roll-0001"))).toMatchObject({ decision: "allow" });
    expect(rolling.authorize(swap("600000", "k-roll-0002"))).toMatchObject({ decision: "deny", code: "hourly_limit_exceeded" });
    now = T0 + 3_600_001;
    expect(rolling.authorize(swap("600000", "k-roll-0003"))).toMatchObject({ decision: "allow" });
  });

  it("enforces max_actions_per_hour across any assets", () => {
    const g = guard({ max_actions_per_hour: 2, budget: { daily_usd: null, weekly_usd: null, monthly_usd: null } });
    expect(g.authorize(swap("1000000", "k-count-0001"))).toMatchObject({ decision: "allow" });
    expect(g.authorize(swap("1000000", "k-count-0002"))).toMatchObject({ decision: "allow" });
    expect(g.authorize(swap("1000000", "k-count-0003"))).toMatchObject({
      decision: "deny",
      code: "max_actions_per_hour_exceeded",
    });
  });

  it("enforces destination allow/except/any rules for transfer and withdraw", () => {
    const treasury = "treasury.near";
    const allowed = guard({
      destinations: {
        mode: "only",
        list: [{ action: "transfer", address: treasury, confidential: true }],
      },
    });
    expect(
      allowed.authorize({ action: "transfer", idempotency_key: "k-dest-0001", asset: USDC, amount: "1000000", recipient: treasury }),
    ).toMatchObject({ decision: "allow" });
    expect(
      allowed.authorize({ action: "transfer", idempotency_key: "k-dest-0002", asset: USDC, amount: "1000000", recipient: "other.near" }),
    ).toMatchObject({ decision: "deny", code: "destination_not_allowed" });

    // A non-confidential transfer entry never matches (fail closed).
    const nonConfidential = guard({
      destinations: { mode: "only", list: [{ action: "transfer", address: treasury, confidential: false }] },
    });
    expect(
      nonConfidential.authorize({ action: "transfer", idempotency_key: "k-dest-0003", asset: USDC, amount: "1000000", recipient: treasury }),
    ).toMatchObject({ decision: "deny", code: "destination_not_allowed" });

    const except = guard({
      destinations: { mode: "except", list: [{ action: "transfer", address: treasury, confidential: true }] },
    });
    expect(
      except.authorize({ action: "transfer", idempotency_key: "k-dest-0004", asset: USDC, amount: "1000000", recipient: treasury }),
    ).toMatchObject({ decision: "deny", code: "destination_not_allowed" });
    expect(
      except.authorize({ action: "transfer", idempotency_key: "k-dest-0005", asset: USDC, amount: "1000000", recipient: "other.near" }),
    ).toMatchObject({ decision: "allow" });

    const any = guard({ destinations: { mode: "any", list: [] } });
    expect(
      any.authorize({ action: "transfer", idempotency_key: "k-dest-0006", asset: USDC, amount: "1000000", recipient: "anyone.near" }),
    ).toMatchObject({ decision: "allow" });

    const withdraw = guard({
      destinations: {
        mode: "only",
        list: [{ action: "withdraw", chain: "bsc", address: "0xAbCdEf0000000000000000000000000000000001", memo: null }],
      },
    });
    expect(
      withdraw.authorize({
        action: "withdraw",
        idempotency_key: "k-withdraw-0001",
        asset: USDC,
        amount: "1000000",
        chain: "BSC",
        recipient: "0xabcdef0000000000000000000000000000000001",
      }),
    ).toMatchObject({ decision: "allow" });
    expect(
      withdraw.authorize({
        action: "withdraw",
        idempotency_key: "k-withdraw-0002",
        asset: USDC,
        amount: "1000000",
        chain: "base",
        recipient: "0xabcdef0000000000000000000000000000000001",
      }),
    ).toMatchObject({ decision: "deny", code: "destination_not_allowed" });

    // A swap is never subject to the destination list.
    expect(allowed.authorize(swap("1000000", "k-dest-swap-01"))).toMatchObject({ decision: "allow" });
  });

  it("fails closed when a USD budget is set but the asset price is unknown", () => {
    const g = guard({}, { prices: {} });
    expect(g.authorize(swap("1000000", "k-noprice-0001"))).toMatchObject({
      decision: "deny",
      code: "asset_price_unknown",
    });
    // Without any USD budget cap, no price is needed.
    const noBudget = guard({ budget: { daily_usd: null, weekly_usd: null, monthly_usd: null } }, { prices: {} });
    expect(noBudget.authorize(swap("1000000", "k-noprice-0002"))).toMatchObject({ decision: "allow" });
  });

  it("enforces weekly and monthly USD budgets", () => {
    const weekly = guard({ budget: { daily_usd: null, weekly_usd: "3", monthly_usd: null } });
    expect(weekly.authorize(swap("2000000", "k-weekly-0001"))).toMatchObject({ decision: "allow" });
    expect(weekly.authorize(swap("2000000", "k-weekly-0002"))).toMatchObject({ decision: "deny", code: "weekly_budget_exceeded" });

    const monthly = guard({ budget: { daily_usd: null, weekly_usd: null, monthly_usd: "3" } });
    expect(monthly.authorize(swap("2000000", "k-monthly-usd-1"))).toMatchObject({ decision: "allow" });
    expect(monthly.authorize(swap("2000000", "k-monthly-usd-2"))).toMatchObject({
      decision: "deny",
      code: "monthly_budget_exceeded",
    });
  });

  it("also prices non-stable assets correctly for the budget (BNB)", () => {
    // 0.01 BNB ≈ $4.74 < $5 daily budget; a second 0.01 BNB would exceed it.
    const g = guard({ limits: { per_transaction: { [BNB]: "10000000000000000" } } });
    expect(g.authorize(swap("10000000000000000", "k-bnb-0001", BNB, USDT))).toMatchObject({ decision: "allow" });
    expect(g.authorize(swap("10000000000000000", "k-bnb-0002", BNB, USDT))).toMatchObject({
      decision: "deny",
      code: "daily_budget_exceeded",
    });
  });
});

describe("DeterministicGuard — idempotency", () => {
  it("rejects malformed Idempotency-Keys", () => {
    const g = guard();
    for (const [i, key] of ["short", "has space in it", "bad/slash/key", "x".repeat(129)].entries()) {
      expect(g.authorize(swap("1000000", key))).toMatchObject({ decision: "deny", code: "invalid_idempotency_key" });
      expect(i).toBeGreaterThanOrEqual(0);
    }
  });

  it("replays an allowed key with the same body without counting spend twice", () => {
    const g = guard();
    const first = g.authorize(swap("2000000", "k-idem-0001"));
    expect(first).toMatchObject({ decision: "allow", replay: false });
    const replay = g.authorize(swap("2000000", "k-idem-0001"));
    expect(replay).toMatchObject({ decision: "allow", replay: true });
    // Only one usage record exists for the key, so a second distinct key still fits ($4 total).
    expect(g.authorize(swap("2000000", "k-idem-0002"))).toMatchObject({ decision: "allow" });
  });

  it("denies the same key with a different body as idempotency_conflict and keeps the original record", () => {
    const g = guard();
    expect(g.authorize(swap("1000000", "k-conflict-0001"))).toMatchObject({ decision: "allow", replay: false });
    expect(g.authorize(swap("1000001", "k-conflict-0001"))).toMatchObject({
      decision: "deny",
      code: "idempotency_conflict",
      replay: false,
    });
    // The original key+body still replays as allowed.
    expect(g.authorize(swap("1000000", "k-conflict-0001"))).toMatchObject({ decision: "allow", replay: true });
  });

  it("caches denials per key and body so a same-key retry is deterministic", () => {
    const g = guard({ frozen: true });
    expect(g.authorize(swap("1000000", "k-denied-0001"))).toMatchObject({
      decision: "deny",
      code: "agent_frozen",
      replay: false,
    });
    expect(g.authorize(swap("1000000", "k-denied-0001"))).toMatchObject({
      decision: "deny",
      code: "agent_frozen",
      replay: true,
    });
    // Different key with same body is evaluated fresh (still denied while frozen).
    expect(g.authorize(swap("1000000", "k-denied-0002"))).toMatchObject({
      decision: "deny",
      code: "agent_frozen",
      replay: false,
    });
  });

  it("stores results and survives a reload from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-test-"));
    try {
      const statePath = join(dir, "guard-state.json");
      const first = new DeterministicGuard({ policy: policy(), prices: priceTable(), now: () => T0, statePath });
      expect(first.authorize(swap("1000000", "k-persist-0001"))).toMatchObject({ decision: "allow" });
      first.recordResult("k-persist-0001", { ok: true, status: { status: "SUCCESS" } });

      const reloaded = new DeterministicGuard({ policy: policy(), prices: priceTable(), now: () => T0, statePath });
      const record = reloaded.getRecord("k-persist-0001");
      expect(record?.decision).toBe("allow");
      expect(reloaded.getResult("k-persist-0001")).toEqual({ ok: true, status: { status: "SUCCESS" } });
      expect(reloaded.authorize(swap("1000000", "k-persist-0001"))).toMatchObject({ decision: "allow", replay: true });
      expect(reloaded.authorize(swap("2000000", "k-persist-0001"))).toMatchObject({
        decision: "deny",
        code: "idempotency_conflict",
      });

      const onDisk = loadGuardState(statePath);
      expect(Object.keys(onDisk.idempotency)).toContain("k-persist-0001");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("DeterministicGuard — durable state & locking", () => {
  it("holds an exclusive lock file around guard state writes and supports re-entry", async () => {
    const { existsSync } = await import("node:fs");
    const { withGuardStateLock } = await import("../src/guard-state.js");
    const dir = mkdtempSync(join(tmpdir(), "guard-lock-test-"));
    try {
      const statePath = join(dir, "guard-state.json");
      const inside = withGuardStateLock(statePath, () => existsSync(`${statePath}.lock`));
      expect(inside).toBe(true);
      expect(existsSync(`${statePath}.lock`)).toBe(false);
      // Nested acquisition in the same process must not deadlock.
      expect(withGuardStateLock(statePath, () => withGuardStateLock(statePath, () => "ok"))).toBe("ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reclaims a stale lock and times out on a fresh lock held elsewhere", async () => {
    const { utimesSync, writeFileSync } = await import("node:fs");
    const { withGuardStateLock } = await import("../src/guard-state.js");
    const dir = mkdtempSync(join(tmpdir(), "guard-lock-test-"));
    try {
      const statePath = join(dir, "guard-state.json");
      const lockPath = `${statePath}.lock`;
      writeFileSync(lockPath, "stale");
      const old = new Date(Date.now() - 120_000);
      utimesSync(lockPath, old, old);
      expect(withGuardStateLock(statePath, () => "recovered", { staleMs: 30_000 })).toBe("recovered");

      writeFileSync(lockPath, "held");
      expect(() =>
        withGuardStateLock(statePath, () => "never", { timeoutMs: 30, retryMs: 5 }),
      ).toThrow(/locked by another process/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes state atomically with 0600 permissions and no temp/lock leftovers", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "guard-state-test-"));
    try {
      const statePath = join(dir, "guard-state.json");
      const g = new DeterministicGuard({ policy: policy(), prices: priceTable(), now: () => T0, statePath });
      expect(g.authorize(swap("1000000", "k-atomic-0001"))).toMatchObject({ decision: "allow" });
      expect(statSync(statePath).mode & 0o777).toBe(0o600);
      const leftovers = readdirSync(dir).filter((name) => name.endsWith(".tmp") || name.endsWith(".lock"));
      expect(leftovers).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serializes shared-state guard instances by reloading under the lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-shared-test-"));
    try {
      const statePath = join(dir, "guard-state.json");
      const a = new DeterministicGuard({ policy: policy(), prices: priceTable(), now: () => T0, statePath });
      const b = new DeterministicGuard({ policy: policy(), prices: priceTable(), now: () => T0, statePath });

      expect(a.authorize(swap("1000000", "k-shared-0001"))).toMatchObject({
        decision: "allow",
        replay: false,
      });
      // b was constructed before a wrote; it must reload and see a's idempotency record.
      expect(b.authorize(swap("1000000", "k-shared-0001"))).toMatchObject({
        decision: "allow",
        replay: true,
      });
      expect(b.authorize(swap("1000000", "k-shared-0002"))).toMatchObject({
        decision: "allow",
        replay: false,
      });
      // a refreshes reads / reloads on mutation and sees b's record too.
      expect(a.authorize(swap("1000000", "k-shared-0002"))).toMatchObject({
        decision: "allow",
        replay: true,
      });
      b.recordResult("k-shared-0001", { ok: true });
      expect(a.getResult("k-shared-0001")).toEqual({ ok: true });
      expect(Object.keys(loadGuardState(statePath).idempotency).sort()).toEqual([
        "k-shared-0001",
        "k-shared-0002",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
