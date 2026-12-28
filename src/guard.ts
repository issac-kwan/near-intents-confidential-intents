import { createHash } from "node:crypto";
import { formatDecimal, isAtomicAmount, usdValueScaled } from "./amount.js";
import type { GuardPolicy } from "./policy.js";
import {
  type GuardState,
  loadGuardState,
  saveGuardState,
  withGuardStateLock,
} from "./guard-state.js";

/**
 * Deterministic guard layer — policy-as-code, fail-closed, idempotent.
 *
 * Every live money action passes through `authorize()` BEFORE any API call. It checks the
 * agent's owner policy locally (defense in depth on top of the Agent API's own enforcement) and
 * records the Idempotency-Key so a retry with the same key replays instead of dispatching a
 * second time. If anything is unknown (missing price, malformed amount, unknown asset id,
 * missing idempotency key) the decision is DENY.
 *
 * Order of checks (stable, so denial codes are deterministic):
 *   agent_frozen → action_not_allowed → invalid_request → invalid_amount →
 *   asset_not_allowed → per_transaction_limit_exceeded → hourly/daily/monthly_limit_exceeded →
 *   max_actions_per_hour_exceeded → destination_not_allowed → asset_price_unknown →
 *   daily/weekly/monthly_budget_exceeded.
 */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;
export const MONTH_MS = 30 * DAY_MS;
const USD_SCALE = 8;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export type SwapAction = {
  action: "swap";
  idempotency_key: string;
  origin_asset: string;
  destination_asset: string;
  amount: string;
  min_amount_out?: string;
};

export type TransferAction = {
  action: "transfer";
  idempotency_key: string;
  asset: string;
  amount: string;
  recipient: string;
};

export type WithdrawAction = {
  action: "withdraw";
  idempotency_key: string;
  asset: string;
  amount: string;
  chain: string;
  recipient: string;
  reference?: string;
};

export type MoneyAction = SwapAction | TransferAction | WithdrawAction;

export type GuardDenialCode =
  | "agent_frozen"
  | "action_not_allowed"
  | "invalid_request"
  | "invalid_amount"
  | "asset_not_allowed"
  | "per_transaction_limit_exceeded"
  | "hourly_limit_exceeded"
  | "daily_limit_exceeded"
  | "monthly_limit_exceeded"
  | "max_actions_per_hour_exceeded"
  | "destination_not_allowed"
  | "asset_price_unknown"
  | "daily_budget_exceeded"
  | "weekly_budget_exceeded"
  | "monthly_budget_exceeded"
  | "invalid_idempotency_key"
  | "idempotency_conflict";

export type GuardAllow = {
  decision: "allow";
  idempotencyKey: string;
  action: MoneyAction["action"];
  /** True when this key+request was already allowed earlier; the caller must NOT dispatch again. */
  replay: boolean;
};

export type GuardDeny = {
  decision: "deny";
  idempotencyKey?: string;
  code: GuardDenialCode;
  reason: string;
  /** True when this denial is a replay of an earlier decision for the same key and request. */
  replay: boolean;
};

export type GuardResult = GuardAllow | GuardDeny;

export type PriceInfo = { usd: string; decimals: number };
export type PriceTable = Record<string, PriceInfo>;

export type GuardOptions = {
  policy: GuardPolicy;
  prices?: PriceTable;
  /** Existing state, or a path to load/persist state (defaults to in-memory). */
  state?: GuardState;
  statePath?: string;
  now?: () => number;
};

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** Stable fingerprint of a proposed action, ignoring its Idempotency-Key. */
export function actionFingerprint(action: Omit<MoneyAction, "idempotency_key">): string {
  return createHash("sha256").update(canonicalJson(action)).digest("hex");
}

function assetLimit(map: Record<string, string> | undefined, asset: string): bigint | null {
  if (!map) return null;
  const raw = map[asset];
  if (raw === undefined) return null;
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`Policy limit for ${asset} is not an atomic-unit integer: ${raw}`);
  }
  return BigInt(raw);
}

function normalizeAddress(address: string): string {
  return address.startsWith("0x") ? address.toLowerCase() : address;
}

export class DeterministicGuard {
  private policy: GuardPolicy;
  private prices: PriceTable;
  private state: GuardState;
  private statePath: string | undefined;
  private reloadOnLock: boolean;
  private now: () => number;

  constructor(options: GuardOptions) {
    this.policy = options.policy;
    this.prices = options.prices ?? {};
    this.now = options.now ?? (() => Date.now());
    this.statePath = options.statePath;
    this.reloadOnLock = options.state === undefined;
    this.state =
      options.state ??
      (options.statePath ? loadGuardState(options.statePath) : { version: 1, idempotency: {}, usage: [] });
  }

  /** Run a state mutation under the shared guard-state lock, refreshing from disk first. */
  private withPersistedState<T>(fn: () => T): T {
    if (!this.statePath) return fn();
    return withGuardStateLock(this.statePath, () => {
      if (this.reloadOnLock) this.state = loadGuardState(this.statePath!);
      return fn();
    });
  }

  /** Live policy object (read-only by convention). */
  getPolicy(): GuardPolicy {
    return this.policy;
  }

  /** The Idempotency-Key's stored record, if any. */
  getRecord(idempotencyKey: string) {
    this.refreshFromDisk();
    return this.state.idempotency[idempotencyKey];
  }

  /** The cached tool result for an allowed key, if dispatch already completed. */
  getResult(idempotencyKey: string): unknown {
    this.refreshFromDisk();
    return this.state.idempotency[idempotencyKey]?.result;
  }

  private refreshFromDisk(): void {
    if (this.reloadOnLock && this.statePath) {
      this.state = loadGuardState(this.statePath);
    }
  }

  /** Stores the tool result for a key (so replays return the original outcome, not a new call). */
  recordResult(idempotencyKey: string, result: unknown): void {
    this.withPersistedState(() => {
      const record = this.state.idempotency[idempotencyKey];
      if (!record) throw new Error(`No guard record for ${idempotencyKey}`);
      record.result = result;
      this.persist();
    });
  }

  authorize(input: MoneyAction): GuardResult {
    return this.withPersistedState(() => this.authorizeLocked(input));
  }

  private authorizeLocked(input: MoneyAction): GuardResult {
    const now = this.now();
    this.prune(now);

    const key = input.idempotency_key;
    if (typeof key !== "string" || !IDEMPOTENCY_KEY_RE.test(key)) {
      return {
        decision: "deny",
        code: "invalid_idempotency_key",
        reason: "Idempotency-Key must be 8–128 characters of A-Z a-z 0-9 . _ : -",
        replay: false,
      };
    }

    const { idempotency_key: _ignored, ...proposed } = input;
    const fingerprint = actionFingerprint(proposed);

    const existing = this.state.idempotency[key];
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          decision: "deny",
          idempotencyKey: key,
          code: "idempotency_conflict",
          reason: "Idempotency-Key was already used for a different request",
          replay: false,
        };
      }
      if (existing.decision === "deny") {
        return {
          decision: "deny",
          idempotencyKey: key,
          code: existing.code as GuardDenialCode,
          reason: existing.reason ?? "denied",
          replay: true,
        };
      }
      return { decision: "allow", idempotencyKey: key, action: input.action, replay: true };
    }

    const denial = this.evaluate(input, now);
    if (denial) {
      this.state.idempotency[key] = {
        fingerprint,
        decision: "deny",
        code: denial.code,
        reason: denial.reason,
        createdAt: now,
      };
      this.persist();
      return { ...denial, idempotencyKey: key, replay: false };
    }

    // Allowed: persist key + usage BEFORE the caller dispatches.
    this.state.idempotency[key] = { fingerprint, decision: "allow", createdAt: now };
    this.recordUsage(input, now);
    this.persist();
    return { decision: "allow", idempotencyKey: key, action: input.action, replay: false };
  }

  /** Returns a denial without side effects, or null when the action passes every guard rule. */
  private evaluate(input: MoneyAction, now: number): Omit<GuardDeny, "idempotencyKey" | "replay"> | null {
    const deny = (code: GuardDenialCode, reason: string) => ({ decision: "deny" as const, code, reason });
    const policy = this.policy;

    if (policy.frozen) return deny("agent_frozen", "Agent is frozen by the owner policy");
    if (!policy.actions.includes(input.action)) {
      return deny("action_not_allowed", `Action "${input.action}" is not allowed by policy.actions`);
    }

    // Shape validation.
    if (input.action === "swap") {
      if (!input.origin_asset || !input.destination_asset) {
        return deny("invalid_request", "origin_asset and destination_asset are required");
      }
      if (input.origin_asset === input.destination_asset) {
        return deny("invalid_request", "origin_asset and destination_asset must differ");
      }
    } else if (input.action === "transfer") {
      if (!input.asset || !input.recipient) return deny("invalid_request", "asset and recipient are required");
    } else {
      if (!input.asset || !input.chain || !input.recipient) {
        return deny("invalid_request", "asset, chain and recipient are required");
      }
    }

    if (!isAtomicAmount(input.amount)) {
      return deny("invalid_amount", "amount must be a canonical positive atomic-unit integer string");
    }
    const amount = BigInt(input.amount);

    const spendAsset = input.action === "swap" ? input.origin_asset : input.asset;
    if (policy.assets !== "any" && !policy.assets.includes(spendAsset)) {
      return deny("asset_not_allowed", `Asset ${spendAsset} is not in policy.assets`);
    }

    // Per-transaction cap.
    const perTx = assetLimit(policy.limits.per_transaction, spendAsset);
    if (perTx !== null && amount > perTx) {
      return deny(
        "per_transaction_limit_exceeded",
        `Amount ${input.amount} exceeds per_transaction limit ${perTx.toString()} for ${spendAsset}`,
      );
    }

    // Rolling per-asset limits.
    const limits: Array<[keyof GuardPolicy["limits"], number, GuardDenialCode]> = [
      ["hourly", HOUR_MS, "hourly_limit_exceeded"],
      ["daily", DAY_MS, "daily_limit_exceeded"],
      ["monthly", MONTH_MS, "monthly_limit_exceeded"],
    ];
    for (const [name, windowMs, code] of limits) {
      const cap = assetLimit(policy.limits[name], spendAsset);
      if (cap === null) continue;
      const spent = this.assetSpentSince(spendAsset, now - windowMs);
      if (spent + amount > cap) {
        return deny(
          code,
          `${name} spend for ${spendAsset} would reach ${(spent + amount).toString()} > limit ${cap.toString()}`,
        );
      }
    }

    // Actions-per-hour cap.
    if (policy.max_actions_per_hour !== null) {
      const count = this.actionCountSince(now - HOUR_MS);
      if (count >= policy.max_actions_per_hour) {
        return deny(
          "max_actions_per_hour_exceeded",
          `Already ${count} money actions in the last hour; cap is ${policy.max_actions_per_hour}`,
        );
      }
    }

    // Destination allow/deny list.
    const destinationDenial = this.checkDestination(input);
    if (destinationDenial) return destinationDenial;

    // USD budget (rolling windows, conservative). Unknown price fails closed.
    const budget = policy.budget;
    const hasBudgetCap = Boolean(budget.daily_usd || budget.weekly_usd || budget.monthly_usd);
    if (hasBudgetCap) {
      const price = this.prices[spendAsset];
      if (!price) return deny("asset_price_unknown", `No USD price configured for ${spendAsset}`);
      let usd: bigint;
      try {
        usd = usdValueScaled(input.amount, price.decimals, price.usd, USD_SCALE);
      } catch (error) {
        return deny("asset_price_unknown", `Invalid price for ${spendAsset}: ${(error as Error).message}`);
      }
      const budgetChecks: Array<["daily_usd" | "weekly_usd" | "monthly_usd", number, GuardDenialCode]> = [
        ["daily_usd", DAY_MS, "daily_budget_exceeded"],
        ["weekly_usd", WEEK_MS, "weekly_budget_exceeded"],
        ["monthly_usd", MONTH_MS, "monthly_budget_exceeded"],
      ];
      for (const [name, windowMs, code] of budgetChecks) {
        const capRaw = budget[name];
        if (capRaw === null) continue;
        const cap = parseBudgetUsd(capRaw);
        const spent = this.usdSpentSince(now - windowMs);
        if (spent + usd > cap) {
          return deny(
            code,
            `${name} would spend $${formatDecimal(spent + usd, USD_SCALE)} > limit $${formatDecimal(cap, USD_SCALE)}`,
          );
        }
      }
    }

    return null;
  }

  private checkDestination(
    input: MoneyAction,
  ): Omit<GuardDeny, "idempotencyKey" | "replay"> | null {
    const { mode, list } = this.policy.destinations;
    // Destination rules govern where funds leave the account (transfer/withdraw). A swap's
    // destination asset is governed by policy.assets and the per-asset limits.
    if (mode === "any" || input.action === "swap") return null;

    let matches = false;
    if (input.action === "transfer") {
      matches = list.some(
        (entry) =>
          entry.action === "transfer" &&
          entry.confidential === true &&
          entry.address === input.recipient,
      );
    } else if (input.action === "withdraw") {
      matches = list.some(
        (entry) =>
          entry.action === "withdraw" &&
          entry.chain.toLowerCase() === input.chain.toLowerCase() &&
          normalizeAddress(entry.address) === normalizeAddress(input.recipient),
      );
    }

    if (mode === "only" && !matches) {
      return {
        decision: "deny",
        code: "destination_not_allowed",
        reason: `Destination is not on the allowlist for ${input.action}`,
      };
    }
    if (mode === "except" && matches) {
      return {
        decision: "deny",
        code: "destination_not_allowed",
        reason: `Destination is on the policy's except list for ${input.action}`,
      };
    }
    return null;
  }

  private recordUsage(input: MoneyAction, now: number): void {
    const spendAsset = input.action === "swap" ? input.origin_asset : input.asset;
    this.state.usage.push({
      at: now,
      kind: "asset",
      action: input.action,
      asset: spendAsset,
      amount: input.amount,
    });
    this.state.usage.push({ at: now, kind: "action", action: input.action });

    const budget = this.policy.budget;
    if (budget.daily_usd || budget.weekly_usd || budget.monthly_usd) {
      const price = this.prices[spendAsset];
      if (price) {
        const usd = usdValueScaled(input.amount, price.decimals, price.usd, USD_SCALE);
        this.state.usage.push({
          at: now,
          kind: "usd",
          action: input.action,
          asset: spendAsset,
          usd: usd.toString(),
        });
      }
    }
  }

  private assetSpentSince(asset: string, cutoff: number): bigint {
    let total = 0n;
    for (const r of this.state.usage) {
      if (r.kind === "asset" && r.asset === asset && r.at > cutoff) total += BigInt(r.amount ?? "0");
    }
    return total;
  }

  private usdSpentSince(cutoff: number): bigint {
    let total = 0n;
    for (const r of this.state.usage) {
      if (r.kind === "usd" && r.at > cutoff) total += BigInt(r.usd ?? "0");
    }
    return total;
  }

  private actionCountSince(cutoff: number): number {
    let count = 0;
    for (const r of this.state.usage) {
      if (r.kind === "action" && r.at > cutoff) count += 1;
    }
    return count;
  }

  /** Drops usage older than the longest accounting window, and old completed idempotency results. */
  private prune(now: number): void {
    this.state.usage = this.state.usage.filter((r) => r.at > now - MONTH_MS);
  }

  private persist(): void {
    if (this.statePath) saveGuardState(this.statePath, this.state);
  }
}

function parseBudgetUsd(value: string): bigint {
  const [whole = "0", frac = ""] = value.split(".");
  const padded = (frac + "0".repeat(USD_SCALE)).slice(0, USD_SCALE);
  return BigInt(whole) * 10n ** BigInt(USD_SCALE) + BigInt(padded || "0");
}
