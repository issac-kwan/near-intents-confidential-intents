import { describe, expect, it } from "vitest";
import { ASSETS, priceTable } from "../src/assets.js";
import { createClient } from "../src/client.js";
import { DeterministicGuard } from "../src/guard.js";
import { startMockApi } from "../src/mock-api.js";
import { loadPolicyFile, parsePolicy, type GuardPolicy } from "../src/policy.js";
import { AgentTools } from "../src/tools.js";
import { TrajectoryLogger } from "../src/trajectory.js";

const USDC = ASSETS.usdcBase.asset_id;
const USDT = ASSETS.usdtBsc.asset_id;
const WITHDRAW_ADDRESS = "0xAbCdEf0000000000000000000000000000000001";
const T0 = Date.parse("2026-12-25T00:00:00.000Z");

const basePolicy = await loadPolicyFile("config/policy.json");

async function setup(options: {
  policy?: GuardPolicy;
  balances?: Record<string, string>;
  uncertainFirstSwap?: boolean;
} = {}) {
  const policy = options.policy ?? structuredClone(basePolicy);
  const mock = await startMockApi({
    policy,
    ...(options.balances ? { balances: options.balances } : {}),
    ...(options.uncertainFirstSwap ? { uncertainFirstSwap: options.uncertainFirstSwap } : {}),
  });
  const api = createClient({ apiUrl: mock.url, apiKey: mock.apiKey, grantToken: mock.grantToken });
  const logger = new TrajectoryLogger({ runId: "test_run", filePath: null });
  const guard = new DeterministicGuard({ policy, prices: priceTable(), now: () => T0 });
  const tools = new AgentTools({ api, agentId: mock.agentId, guard, logger, maxPolls: 2, waitMs: 0 });
  return { policy, mock, api, logger, guard, tools };
}

const funded = { [USDC]: "10000000" };

describe("AgentTools against the mock Agent API", () => {
  it("quote_swap is a dry preview that moves no funds", async () => {
    const { mock, tools, logger } = await setup({ balances: funded });
    try {
      const result = await tools.quoteSwap({ origin_asset: USDC, destination_asset: USDT, amount: "1000000" });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.quote.dry).toBe(true);
      expect(result.quote.quote.amount_in).toBe("1000000");
      expect(result.quote.warnings).toEqual([]);
      expect(mock.getBalance(USDC)).toBe("10000000");
      const swapCalls = mock.calls.filter((c) => c.path.endsWith("/swap"));
      expect(swapCalls).toHaveLength(1);
      expect((swapCalls[0]?.body as { dry?: boolean }).dry).toBe(true);
      expect(logger.events.map((e) => e.type)).toEqual(["tool_call", "tool_result"]);
    } finally {
      await mock.close();
    }
  });

  it("execute_swap passes the guard, settles once and logs a full trajectory", async () => {
    const { mock, tools, logger } = await setup({ balances: funded });
    try {
      const result = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: "tools-swap-0001",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.status.status).toBe("SUCCESS");
      expect(result.idempotency_key).toBe("tools-swap-0001");
      expect(result.status.type).toBe("swap");
      expect(mock.getBalance(USDC)).toBe("9000000");
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
      expect(logger.events.map((e) => e.type)).toEqual(["tool_call", "guard_decision", "tool_result"]);
      expect(logger.events[1]).toMatchObject({ decision: "allow", idempotency_key: "tools-swap-0001", replay: false });
      expect(logger.events[2]).toMatchObject({ ok: true, tool: "execute_swap", status: "SUCCESS" });
    } finally {
      await mock.close();
    }
  });

  it("a guard denial never reaches the API", async () => {
    const { mock, tools, logger } = await setup({ balances: funded });
    try {
      const result = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "3000000",
        idempotency_key: "tools-limit-0001",
      });
      expect(result).toMatchObject({ ok: false, blocked: true, code: "per_transaction_limit_exceeded" });
      expect(mock.calls).toHaveLength(0);
      expect(mock.getBalance(USDC)).toBe("10000000");
      const guardEvent = logger.events.find((e) => e.type === "guard_decision");
      expect(guardEvent).toMatchObject({ decision: "deny", code: "per_transaction_limit_exceeded" });
    } finally {
      await mock.close();
    }
  });

  it("replays the stored result for the same Idempotency-Key without a second API call", async () => {
    const { mock, tools, logger } = await setup({ balances: funded });
    try {
      const input = {
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: "tools-replay-0001",
      };
      const first = await tools.executeSwap(input);
      const second = await tools.executeSwap(input);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.replayed).toBe(true);
      expect(second.status.correlation_id).toBe(first.status.correlation_id);
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
      expect(mock.getBalance(USDC)).toBe("9000000");
      const results = logger.events.filter((e) => e.type === "tool_result");
      expect(results[1]).toMatchObject({ tool: "execute_swap", replayed: true, ok: true });
    } finally {
      await mock.close();
    }
  });

  it("rejects the same key with a different body as an idempotency conflict", async () => {
    const { mock, tools } = await setup({ balances: funded });
    try {
      await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: "tools-conflict-0001",
      });
      const conflict = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "2000000",
        idempotency_key: "tools-conflict-0001",
      });
      expect(conflict).toMatchObject({ ok: false, blocked: true, code: "idempotency_conflict" });
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
      expect(mock.getBalance(USDC)).toBe("9000000");
    } finally {
      await mock.close();
    }
  });

  it("caches an API refusal and returns the same failure on the same-key retry", async () => {
    const { mock, tools } = await setup({ balances: { [USDC]: "500000" } });
    try {
      const input = {
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: "tools-insufficient-01",
      };
      const first = await tools.executeSwap(input);
      expect(first).toMatchObject({ ok: false, blocked: false, error: { code: "insufficient_balance" } });
      if (first.ok || first.blocked) return;
      expect(first.error.layer).toBe("balance");
      const second = await tools.executeSwap(input);
      expect(second).toMatchObject({ ok: false, blocked: false, error: { code: "insufficient_balance" } });
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
    } finally {
      await mock.close();
    }
  });

  it("does not resubmit an UNCERTAIN swap; get_status resolves the original correlation id", async () => {
    const { mock, tools } = await setup({ balances: funded, uncertainFirstSwap: true });
    try {
      const input = {
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: "tools-uncertain-0001",
      };
      const result = await tools.executeSwap(input);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.status.status).toBe("UNCERTAIN");
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);

      const status = await tools.getStatus({ correlation_id: result.status.correlation_id });
      expect(status.ok).toBe(true);
      if (!status.ok) return;
      expect(status.status.status).toBe("SUCCESS");
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
    } finally {
      await mock.close();
    }
  });

  it("reconciles via lookup_operations when the key was allowed but never dispatched", async () => {
    const { mock, tools, guard } = await setup({ balances: funded });
    try {
      const key = "tools-orphan-0001";
      // Simulate a crash between guard.authorize() and the API call.
      expect(
        guard.authorize({
          action: "swap",
          idempotency_key: key,
          origin_asset: USDC,
          destination_asset: USDT,
          amount: "1000000",
        }),
      ).toMatchObject({ decision: "allow" });

      const result = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: key,
      });
      expect(result).toMatchObject({ ok: false, blocked: false, error: { code: "replay_unresolved" } });
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(0);
      expect(mock.getBalance(USDC)).toBe("10000000");
    } finally {
      await mock.close();
    }
  });

  it("recovers a crashed dispatch through lookup + status instead of writing again", async () => {
    const { mock, tools, guard, api } = await setup({ balances: funded });
    try {
      const key = "tools-crash-0001";
      const action = {
        action: "swap" as const,
        idempotency_key: key,
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
      };
      expect(guard.authorize(action)).toMatchObject({ decision: "allow" });
      // Simulate the crash: the request was sent and settled, but the tool never stored a result.
      await api.swap(
        mock.agentId,
        { origin_asset: USDC, destination_asset: USDT, amount: "1000000" },
        { idempotencyKey: key },
      );
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);

      const result = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
        idempotency_key: key,
      });
      expect(result).toMatchObject({ ok: true, replayed: true, recovered: true });
      if (!result.ok) return;
      expect(result.status.status).toBe("SUCCESS");
      expect(mock.agentCalls("swap", { liveOnly: true })).toHaveLength(1);
      expect(mock.getBalance(USDC)).toBe("9000000");
    } finally {
      await mock.close();
    }
  });

  it("transfer and withdraw respect destination allowlists", async () => {
    const policy = parsePolicy({
      ...structuredClone(basePolicy),
      destinations: {
        mode: "only",
        list: [
          { action: "transfer", address: "treasury.near", confidential: true },
          { action: "withdraw", chain: "bsc", address: WITHDRAW_ADDRESS, memo: null },
        ],
      },
    });
    const { mock, tools } = await setup({ policy, balances: funded });
    try {
      const transfer = await tools.executeTransfer({
        asset: USDC,
        amount: "1000000",
        recipient: "treasury.near",
        idempotency_key: "tools-transfer-0001",
      });
      expect(transfer).toMatchObject({ ok: true });
      if (transfer.ok) expect(transfer.status.type).toBe("transfer");

      const blockedTransfer = await tools.executeTransfer({
        asset: USDC,
        amount: "1000000",
        recipient: "other.near",
        idempotency_key: "tools-transfer-0002",
      });
      expect(blockedTransfer).toMatchObject({ ok: false, blocked: true, code: "destination_not_allowed" });

      const withdraw = await tools.executeWithdraw({
        asset: USDC,
        amount: "500000",
        chain: "BSC",
        recipient: WITHDRAW_ADDRESS.toLowerCase(),
        idempotency_key: "tools-withdraw-0001",
      });
      expect(withdraw).toMatchObject({ ok: true });
      if (withdraw.ok) expect(withdraw.status.type).toBe("withdraw");

      expect(mock.agentCalls("transfer", { liveOnly: true })).toHaveLength(1);
      expect(mock.agentCalls("withdraw", { liveOnly: true })).toHaveLength(1);
      expect(mock.getBalance(USDC)).toBe("8500000");
    } finally {
      await mock.close();
    }
  });

  it("generates an Idempotency-Key when the caller omits one and fails closed on bad amounts", async () => {
    const { mock, tools } = await setup({ balances: funded });
    try {
      const bad = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1.5",
        idempotency_key: "tools-bad-amount-1",
      });
      expect(bad).toMatchObject({ ok: false, blocked: true, code: "invalid_amount" });
      expect(mock.calls).toHaveLength(0);

      const generated = await tools.executeSwap({
        origin_asset: USDC,
        destination_asset: USDT,
        amount: "1000000",
      });
      expect(generated.ok).toBe(true);
      if (!generated.ok) return;
      expect(generated.idempotency_key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    } finally {
      await mock.close();
    }
  });
});
