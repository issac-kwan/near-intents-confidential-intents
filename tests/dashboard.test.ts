import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDashboardServer, parseTrajectoryText, renderMarkdown, type DashboardOptions } from "../src/dashboard.js";
import type { InspectView } from "../src/inspect.js";

async function withServer<T>(options: DashboardOptions, fn: (base: string) => Promise<T>): Promise<T> {
  const server = createDashboardServer(options);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("server has no port");
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const EVENTS = [
  {
    ts: "2026-12-25T10:00:00.000Z",
    run_id: "demo_test",
    seq: 1,
    type: "run_started",
    agent_id: "agent_mock_0001",
    title: "Demo <img src=x onerror=alert(1)>",
  },
  {
    ts: "2026-12-25T10:00:00.100Z",
    run_id: "demo_test",
    seq: 2,
    type: "tool_call",
    tool: "execute_swap",
    input: {
      origin_asset: "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
      destination_asset: "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
      amount: "1000000",
      idempotency_key: "demo-swap-0001",
    },
  },
  {
    ts: "2026-12-25T10:00:00.110Z",
    run_id: "demo_test",
    seq: 3,
    type: "guard_decision",
    tool: "execute_swap",
    decision: "allow",
    replay: false,
    idempotency_key: "demo-swap-0001",
  },
  {
    ts: "2026-12-25T10:00:00.200Z",
    run_id: "demo_test",
    seq: 4,
    type: "tool_result",
    tool: "execute_swap",
    ok: true,
    status: "SUCCESS",
    correlation_id: "cor_000001",
    idempotency_key: "demo-swap-0001",
    result: { ok: true, status: { correlation_id: "cor_000001", status: "SUCCESS" } },
  },
  {
    ts: "2026-12-25T10:00:00.210Z",
    run_id: "demo_test",
    seq: 5,
    type: "tool_call",
    tool: "execute_swap",
    input: { amount: "1000000", idempotency_key: "demo-swap-0001" },
  },
  {
    ts: "2026-12-25T10:00:00.211Z",
    run_id: "demo_test",
    seq: 6,
    type: "guard_decision",
    tool: "execute_swap",
    decision: "allow",
    replay: true,
    idempotency_key: "demo-swap-0001",
  },
  {
    ts: "2026-12-25T10:00:00.212Z",
    run_id: "demo_test",
    seq: 7,
    type: "tool_result",
    tool: "execute_swap",
    ok: true,
    replayed: true,
    status: { correlation_id: "cor_000001", status: "SUCCESS" },
    idempotency_key: "demo-swap-0001",
  },
  {
    ts: "2026-12-25T10:00:00.300Z",
    run_id: "demo_test",
    seq: 8,
    type: "tool_call",
    tool: "execute_transfer",
    input: { recipient: "stranger.near", idempotency_key: "demo-transfer-0001" },
  },
  {
    ts: "2026-12-25T10:00:00.301Z",
    run_id: "demo_test",
    seq: 9,
    type: "guard_decision",
    tool: "execute_transfer",
    decision: "deny",
    code: "destination_not_allowed",
    reason: "Destination is not on the allowlist",
    replay: false,
    idempotency_key: "demo-transfer-0001",
  },
  {
    ts: "2026-12-25T10:00:00.302Z",
    run_id: "demo_test",
    seq: 10,
    type: "tool_result",
    tool: "execute_transfer",
    ok: false,
    blocked: true,
    code: "destination_not_allowed",
    idempotency_key: "demo-transfer-0001",
  },
  { ts: "2026-12-25T10:00:00.400Z", run_id: "demo_test", seq: 11, type: "run_finished", mode: "offline_demo" },
];

const SAMPLE = EVENTS.map((e) => JSON.stringify(e)).join("\n") + "\n";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "dashboard-test-"));
}

describe("dashboard trace parsing", () => {
  it("summarizes swaps, guard decisions, replays and denials", () => {
    const parsed = parseTrajectoryText("demo_test.jsonl", SAMPLE);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.sessions).toHaveLength(1);
    const summary = parsed.sessions[0]!.summary;
    expect(summary.runId).toBe("demo_test");
    expect(summary.kind).toBe("demo");
    expect(summary.agentId).toBe("agent_mock_0001");
    expect(summary.toolCalls).toBe(3);
    expect(summary.guardAllow).toBe(2);
    expect(summary.guardDeny).toBe(1);
    expect(summary.replays).toBe(1);
    expect(summary.liveSwaps).toBe(1);
    expect(summary.successfulSwaps).toBe(1);
    expect(summary.deniedCodes).toEqual({ destination_not_allowed: 1 });
    expect(summary.finalStatus).toBe("SUCCESS");
    expect(summary.swaps[0]?.status).toBe("SUCCESS");
    expect(summary.swaps[1]?.replayed).toBe(true);
    expect(summary.swaps[0]?.amount).toBe("1000000");
  });

  it("splits concatenated sessions and reports malformed lines without crashing", () => {
    const raw = `${SAMPLE}{"not json"}\n${SAMPLE}`;
    const parsed = parseTrajectoryText("legacy.jsonl", raw);
    expect(parsed.sessions).toHaveLength(2);
    expect(parsed.sessions[0]!.summary.runId).toBe("demo_test");
    expect(parsed.sessions[1]!.index).toBe(1);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0]?.line).toBe(12);
  });
});

describe("dashboard HTTP server", () => {
  it("renders the runs overview, detail, eval report and security headers", async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "demo_test.jsonl"), SAMPLE);
      const reportPath = join(dir, "EVAL_REPORT.md");
      writeFileSync(
        reportPath,
        "# Eval Report\n\n- Scenario results: **3/3 scenarios passed**\n- Grader checks: **7/7 passed**\n- Global invariants: **9/9 passed**\n\n| ID | Result |\n| --- | --- |\n| S01 | PASS |\n\n```json\n{\"ok\":true}\n```\n<script>alert(1)</script>\n",
      );

      await withServer({ traceDir: dir, reportPath }, async (base) => {
        const home = await fetch(`${base}/`);
        expect(home.status).toBe(200);
        expect(home.headers.get("content-security-policy")).toContain("default-src 'none'");
        const homeHtml = await home.text();
        expect(homeHtml).toContain("demo_test");
        expect(homeHtml).toContain("/runs/demo_test.jsonl?session=0");
        expect(homeHtml).toContain("1/1");
        expect(homeHtml).toContain("1 deny");
        expect(homeHtml).toContain("3/3");
        expect(homeHtml).not.toContain("<img src=x");

        const detail = await fetch(`${base}/runs/demo_test.jsonl?session=0`);
        expect(detail.status).toBe(200);
        const detailHtml = await detail.text();
        expect(detailHtml).toContain("Guard decisions");
        expect(detailHtml).toContain("destination_not_allowed");
        expect(detailHtml).toContain("demo-swap-0001");
        expect(detailHtml).toContain("SUCCESS");
        expect(detailHtml).toContain("replayed");
        expect(detailHtml).not.toContain("<img src=x");
        expect(detailHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");

        const evalPage = await fetch(`${base}/eval`);
        expect(evalPage.status).toBe(200);
        const evalHtml = await evalPage.text();
        expect(evalHtml).toContain("<table>");
        expect(evalHtml).toContain("3/3");
        expect(evalHtml).toContain("PASS");
        expect(evalHtml).not.toContain("<script>alert(1)</script>");
        expect(evalHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

        const health = await fetch(`${base}/healthz`);
        expect(await health.json()).toEqual({ ok: true });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects writes, traversal paths and unknown sessions", async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "demo_test.jsonl"), SAMPLE);

      await withServer({ traceDir: dir }, async (base) => {
        const post = await fetch(`${base}/`, { method: "POST" });
        expect(post.status).toBe(405);
        expect(post.headers.get("allow")).toBe("GET, HEAD");

        expect((await fetch(`${base}/runs/..%2Fsecret.jsonl`)).status).toBe(404);
        expect((await fetch(`${base}/runs/%2e%2e%2fpackage.json`)).status).toBe(404);
        expect((await fetch(`${base}/runs/missing.jsonl`)).status).toBe(404);
        expect((await fetch(`${base}/runs/demo_test.jsonl?session=9`)).status).toBe(404);
        expect((await fetch(`${base}/runs/demo_test.jsonl?session=abc`)).status).toBe(400);
        expect((await fetch(`${base}/nope`)).status).toBe(404);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renders live inspect data when configured and escapes errors when not", async () => {
    const dir = tempDir();
    try {
      const view = {
        agent: {
          id: "agent_live",
          name: "Treasury <agent>",
          status: "ACTIVE",
          owner: { type: "near", account_id: "owner.near", public_key: "ed25519:pub" },
          wallet: { near_account_id: "wallet.near" },
        },
        policy: {
          status: "APPLIED",
          revision: 1,
          policy_hash: "abc123",
          applied_at: "2026-12-25T00:00:00.000Z",
          provider_policy_synced: true,
          cooldowns: {},
          usage: { budget: { daily: { limit_usd: "5", spent_usd: "1", remaining_usd: "4" } } },
          policy: {},
        },
        balances: [
          { symbol: "USDC", blockchain: "base", balance: "9", available: "9", price: 0.9997, asset_id: "nep141:usdc" },
        ],
        grants: [
          { grant_id: "grant_1", label: "runtime", credential_type: "token", issued_at: null, expires_at: null, revoked_at: null, revoked_reason: null },
        ],
      } as unknown as InspectView;

      await withServer({ traceDir: dir, liveLoader: async () => view }, async (base) => {
        const live = await fetch(`${base}/live`);
        expect(live.status).toBe(200);
        const html = await live.text();
        expect(html).toContain("agent_live");
        expect(html).toContain("Treasury &lt;agent&gt;");
        expect(html).toContain("grant_1");
        expect(html).toContain("nep141:usdc");
        expect(html).toContain("1 / 5 USD");
      });

      await withServer({ traceDir: dir }, async (base) => {
        const notConfigured = await (await fetch(`${base}/live`)).text();
        expect(notConfigured).toContain("Live inspect is not configured");
      });

      await withServer(
        {
          traceDir: dir,
          liveLoader: async () => {
            throw new Error("upstream <boom>");
          },
        },
        async (base) => {
          const failed = await (await fetch(`${base}/live`)).text();
          expect(failed).toContain("Live inspect failed");
          expect(failed).toContain("upstream &lt;boom&gt;");
          expect(failed).not.toContain("upstream <boom>");
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renders minimal markdown without raw HTML", () => {
    const html = renderMarkdown("## Title\n\n- a **bold** item\n- `code`\n\n[x](javascript:alert(1)) [ok](https://example.com)\n");
    expect(html).toContain("<h2>Title</h2>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('href="https://example.com"');
  });
});
