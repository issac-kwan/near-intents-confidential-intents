import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ASSET_LIST, type AssetMeta } from "./assets.js";
import { formatDecimal } from "./amount.js";
import type { GuardPolicy } from "./policy.js";

/**
 * Local mock of the NEAR Intents Agent API subset used by this repo.
 *
 * It exists so Day 1 scripts (dry-run), the Day 2 tool layer, the guard and the eval harness
 * can be exercised end-to-end offline with the real `@near-intents-agent-api/sdk` client.
 * It is NOT a reimplementation of the API's enforcement: the guard's checks are local defense
 * in depth; the mock only models transport shapes, idempotency replay and status transitions.
 */

export const MOCK_API_KEY = "mock-partner-api-key";
export const MOCK_GRANT_TOKEN = `ngt_${"m".repeat(43)}`;
export const MOCK_AGENT_ID = "agent_mock_0001";

const PRICE_SCALE = 8;

export type MockCall = {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
  idempotencyKey: string | null;
  hasApiKey: boolean;
  hasGrantToken: boolean;
  status: number;
};

export type MockApiOptions = {
  agentId?: string;
  apiKey?: string;
  grantToken?: string;
  policy: GuardPolicy;
  tokens?: readonly AssetMeta[];
  /** Initial confidential balances in atomic units, keyed by asset id. */
  balances?: Record<string, string>;
  /** First live swap is created as UNCERTAIN and resolves to SUCCESS on the next status read. */
  uncertainFirstSwap?: boolean;
  ownerAccountId?: string;
  name?: string;
};

export type MockApi = {
  url: string;
  port: number;
  agentId: string;
  apiKey: string;
  grantToken: string;
  calls: MockCall[];
  agentCalls(kind: "swap" | "transfer" | "withdraw", options?: { liveOnly?: boolean }): MockCall[];
  /** Current confidential balance in atomic units. */
  getBalance(assetId: string): string;
  close(): Promise<void>;
};

type StoredStatus = {
  status: Record<string, unknown> & { correlation_id: string; status: string };
  resolveOnRead?: boolean;
  idempotencyKey?: string;
  liveSwap?: boolean;
  liveTransfer?: boolean;
  liveWithdraw?: boolean;
};

type StoredIntent = {
  correlationId: string;
  type: string;
  agentId: string;
  body: Record<string, unknown>;
  generated: Record<string, unknown>;
  status: "PENDING_SIGNATURE" | "SUCCESS";
};

type TokenMeta = {
  asset_id: string;
  symbol: string;
  decimals: number;
  blockchain: string;
  price: number;
  price_updated_at: string;
  price_expires_at: string | null;
};

export async function startMockApi(options: MockApiOptions): Promise<MockApi> {
  const apiKey = options.apiKey ?? MOCK_API_KEY;
  const grantToken = options.grantToken ?? MOCK_GRANT_TOKEN;
  const agentId = options.agentId ?? MOCK_AGENT_ID;
  const ownerAccountId = options.ownerAccountId ?? "owner.near";
  const name = options.name ?? "Mock treasury agent";
  const assets: readonly AssetMeta[] = options.tokens ?? ASSET_LIST;
  const assetById = new Map(assets.map((a) => [a.asset_id, a]));
  const nowIso = () => new Date().toISOString();

  const tokens: TokenMeta[] = assets.map((a) => ({
    asset_id: a.asset_id,
    symbol: a.symbol,
    decimals: a.decimals,
    blockchain: a.blockchain,
    price: Number(a.price_usd),
    price_updated_at: nowIso(),
    price_expires_at: null,
  }));
  const tokenById = new Map(tokens.map((t) => [t.asset_id, t]));

  const balances = new Map<string, bigint>();
  for (const asset of assets) balances.set(asset.asset_id, 0n);
  for (const [asset, raw] of Object.entries(options.balances ?? {})) {
    if (!/^[0-9]+$/.test(raw)) throw new Error(`Mock balance for ${asset} must be an integer string`);
    balances.set(asset, BigInt(raw));
  }

  let policy: GuardPolicy = structuredClone(options.policy);
  let uncertainSwapPending = options.uncertainFirstSwap === true;
  const calls: MockCall[] = [];
  const statuses = new Map<string, StoredStatus>();
  const intents = new Map<string, StoredIntent>();
  // Idempotency cache keyed by `${path}|${key}`.
  const writeCache = new Map<string, { bodyHash: string; statusCode: number; body: unknown }>();
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}_${(++counter).toString().padStart(6, "0")}`;

  const recordCall = (entry: MockCall) => calls.push(entry);

  function send(res: ServerResponse, statusCode: number, body: unknown) {
    res.writeHead(statusCode, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  function sendError(
    res: ServerResponse,
    statusCode: number,
    code: string,
    detail: string,
    layer: "request" | "auth" | "grant" | "policy" | "budget" | "balance" | "provider" | "api" = "request",
    meta?: Record<string, unknown>,
  ) {
    send(res, statusCode, {
      errors: [
        {
          status: String(statusCode),
          code,
          layer,
          title: code,
          detail,
          ...(meta ? { meta: { retryable: false, ...meta } } : {}),
        },
      ],
    });
  }

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (chunks.length === 0) return undefined;
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? JSON.parse(text) : undefined;
  }

  const budgetView = () => {
    const mk = (cap: string | null) => ({
      limit_usd: cap,
      spent_usd: cap === null ? null : "0",
      remaining_usd: cap === null ? null : cap,
      resets_at: null,
    });
    return { daily: mk(policy.budget.daily_usd), weekly: mk(policy.budget.weekly_usd), monthly: mk(policy.budget.monthly_usd) };
  };

  const policyView = () => ({
    wallet_id: `wallet_${agentId}`,
    revision: 1,
    policy_hash: `mock_policy_hash_${agentId}`,
    status: "APPLIED",
    applied_at: nowIso(),
    transaction_hash: null,
    provider_policy_synced: true,
    cooldowns: { policy_change_available_at: null, unfreeze_available_at: null },
    policy,
    usage: {
      budget: budgetView(),
      timelock: { delay_ms: policy.timelock_ms, scheduled_count: 0 },
    },
  });

  const agentView = () => ({
    id: agentId,
    name,
    external_user_id: null,
    status: "ACTIVE",
    archived: false,
    deleted: false,
    owner: { type: "near", account_id: ownerAccountId, public_key: "ed25519:mockownerkey" },
    owner_account: { account_id: ownerAccountId, public_key: "ed25519:mockownerkey", authority: "wallet" },
    wallet: {
      wallet_id: `wallet_${agentId}`,
      near_account_id: `wallet_${agentId}.near`,
      evm_account_id: null,
      solana_account_id: null,
    },
    created_at: nowIso(),
    cooldowns: { policy_change_available_at: null, unfreeze_available_at: null },
  });

  const balancesView = (query: URLSearchParams) => {
    const source = query.get("source") ?? "confidential";
    const assetFilter = query.get("asset");
    if (source !== "confidential") {
      return {
        near_account_id: `wallet_${agentId}.near`,
        source,
        balances: [],
      };
    }
    const entries = tokens
      .filter((t) => !assetFilter || t.asset_id === assetFilter)
      .map((t) => {
        const raw = balances.get(t.asset_id) ?? 0n;
        const rawStr = raw.toString();
        const human = formatDecimal(raw, t.decimals);
        return {
          asset_id: t.asset_id,
          symbol: t.symbol,
          decimals: t.decimals,
          blockchain: t.blockchain,
          price: t.price,
          price_updated_at: t.price_updated_at,
          price_expires_at: t.price_expires_at,
          balance_raw: rawStr,
          balance: human,
          available_raw: rawStr,
          available: human,
        };
      });
    return { near_account_id: `wallet_${agentId}.near`, source, balances: entries };
  };

  function priceScaled(assetId: string): bigint {
    const t = tokenById.get(assetId);
    if (!t) throw new Error(`Mock has no token ${assetId}`);
    return BigInt(Math.round(t.price * 10 ** PRICE_SCALE));
  }

  /** Price-based mock conversion: amountOut in destination atomic units. */
  function convert(originAsset: string, destinationAsset: string, amountIn: bigint): bigint {
    const o = tokenById.get(originAsset);
    const d = tokenById.get(destinationAsset);
    if (!o || !d) throw new Error("unknown token");
    const pIn = priceScaled(originAsset);
    const pOut = priceScaled(destinationAsset);
    return (amountIn * pIn * 10n ** BigInt(d.decimals)) / (pOut * 10n ** BigInt(o.decimals));
  }

  function buildQuote(
    type: "swap" | "withdraw",
    originAsset: string,
    destinationAsset: string,
    amount: string,
    minOut: string | undefined,
  ) {
    const o = tokenById.get(originAsset);
    if (!o) throw new Error(`unsupported origin token ${originAsset}`);
    const amountIn = BigInt(amount);
    const amountOut =
      type === "swap"
        ? convert(originAsset, destinationAsset, amountIn)
        : (amountIn * 999n) / 1000n; // 0.1% mock withdrawal fee
    const minAmountOut = minOut ?? ((amountOut * 99n) / 100n).toString();
    const usd = (amountIn * priceScaled(originAsset)) / 10n ** BigInt(o.decimals);
    return {
      dry: true,
      type,
      quote: {
        amount_in: amount,
        amount_out: amountOut.toString(),
        min_amount_out: minAmountOut,
        amount_in_usd: formatDecimal(usd, PRICE_SCALE),
        amount_out_usd: formatDecimal(usd, PRICE_SCALE),
        ...(type === "withdraw" ? { withdraw_fee: (amountIn - amountOut).toString() } : {}),
      },
      spend: {
        amount_usd: formatDecimal(usd, PRICE_SCALE),
        budget: budgetView(),
      },
      owner_approval: policy.owner_approval,
      fee: { amount_usd: "0", percent: "0" },
      warnings: [] as Array<{ code: string; detail: string }>,
    };
  }

  function statusResponse(
    type: "swap" | "transfer" | "withdraw" | "deposit" | "agent_create" | "grant_issue",
    details: Record<string, unknown>,
    status: string,
    correlationId: string,
  ): Record<string, unknown> & { correlation_id: string; status: string } {
    const now = nowIso();
    return {
      correlation_id: correlationId,
      agent_id: agentId,
      status,
      failure_code: null,
      created_at: now,
      updated_at: now,
      dispatch_committed_at: status === "SUCCESS" ? now : null,
      grant: { id: "grant_mock_0001", label: "mock grant" },
      type,
      details,
    };
  }

  function checkIdempotency(
    path: string,
    key: string | null,
    bodyText: string,
  ):
    | { kind: "missing" }
    | { kind: "conflict" }
    | { kind: "replay"; statusCode: number; body: unknown }
    | { kind: "fresh"; cacheKey: string; bodyHash: string } {
    if (!key) return { kind: "missing" };
    const cacheKey = `${path}|${key}`;
    const bodyHash = createHash("sha256").update(bodyText).digest("hex");
    const cached = writeCache.get(cacheKey);
    if (!cached) return { kind: "fresh", cacheKey, bodyHash };
    if (cached.bodyHash !== bodyHash) return { kind: "conflict" };
    return { kind: "replay", statusCode: cached.statusCode, body: cached.body };
  }

  function cacheWrite(cacheKey: string, bodyHash: string, statusCode: number, body: unknown) {
    writeCache.set(cacheKey, { bodyHash, statusCode, body });
  }

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      if (!res.headersSent) sendError(res, 500, "mock_internal_error", String(error), "api");
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://mock.local");
    const path = url.pathname;
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    const hasApiKey = req.headers["x-api-key"] === apiKey;
    const hasGrantToken = req.headers["x-grant-token"] === grantToken;
    const idempotencyKey = (req.headers["idempotency-key"] as string | undefined) ?? null;
    const rawBody = method === "GET" || method === "HEAD" ? undefined : await readBody(req);

    const finish = (statusCode: number, body: unknown) => {
      recordCall({
        method,
        path,
        query,
        ...(rawBody !== undefined ? { body: rawBody } : {}),
        idempotencyKey,
        hasApiKey,
        hasGrantToken,
        status: statusCode,
      });
      send(res, statusCode, body);
    };
    const fail = (
      statusCode: number,
      code: string,
      detail: string,
      layer: "request" | "auth" | "grant" | "policy" | "budget" | "balance" | "provider" | "api" = "request",
      meta?: Record<string, unknown>,
    ) => {
      recordCall({
        method,
        path,
        query,
        ...(rawBody !== undefined ? { body: rawBody } : {}),
        idempotencyKey,
        hasApiKey,
        hasGrantToken,
        status: statusCode,
      });
      sendError(res, statusCode, code, detail, layer, meta);
    };

    // ── Public endpoints ────────────────────────────────────────────────────
    if (method === "GET" && path === "/v1/network") {
      return finish(200, {
        network: "mainnet",
        contract_id: "intents.near",
        supported_owner_types: ["near", "passkey"],
        status: {
          overall: "operational",
          checked_at: nowIso(),
          components: [{ id: "one_click", status: "operational", reason: null, affects: [], since: null, checked_at: nowIso() }],
        },
      });
    }
    if (method === "GET" && path === "/v1/tokens") {
      return finish(200, { data: tokens });
    }

    // Everything else requires the partner API key.
    if (!hasApiKey) return fail(401, "unauthorized", "Missing or invalid X-API-Key", "auth");

    if (method === "GET" && path === "/v1/whoami") {
      return finish(200, { api_key_id: "mock-api-key-id", tenant_id: "mock-tenant" });
    }

    // ── Owner intents (minimal mock for D1 script smoke runs) ───────────────
    if (method === "POST" && path === "/v1/generate-intent") {
      const body = (rawBody ?? {}) as Record<string, unknown>;
      const type = String(body.type ?? "");
      const correlationId = nextId("cor");
      let targetAgentId = String(body.agent_id ?? agentId);
      if (type === "agent_create") targetAgentId = nextId("agent_mock");
      const nonce = randomBytes(32).toString("base64");
      let preview: Record<string, unknown> = { summary: `Mock ${type} preview` };
      if (type === "agent_create") {
        targetAgentId = nextId("agent_mock");
        preview = {
          summary: `Create agent "${String(body.name ?? "")}"`,
          revision: 1,
          policy_hash: `mock_policy_hash_${targetAgentId}`,
          policy: body.policy,
          ...(body.grant ? { grant: { grant_id: `grant_${targetAgentId}`, label: (body.grant as { label?: string }).label ?? "grant", credential_type: "token" } } : {}),
        };
      } else if (type === "grant_issue") {
        preview = {
          summary: `Issue grant "${String(body.label ?? "")}"`,
          grant: {
            grant_id: `grant_${targetAgentId}_${++counter}`,
            label: String(body.label ?? ""),
            credential_type: "token",
            expires_at: body.expires_at,
          },
        };
      }
      const generated = {
        correlation_id: correlationId,
        type,
        agent_id: targetAgentId,
        status: "PENDING_SIGNATURE",
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        signer: body.owner ?? { type: "near", account_id: ownerAccountId },
        intent: {
          standard: "nep413",
          payload: { message: `Mock owner intent ${type} ${correlationId}`, recipient: "intents.near", nonce },
        },
        preview,
      };
      intents.set(correlationId, {
        correlationId,
        type,
        agentId: targetAgentId,
        body,
        generated,
        status: "PENDING_SIGNATURE",
      });
      statuses.set(correlationId, {
        status: {
          correlation_id: correlationId,
          agent_id: targetAgentId,
          status: "PENDING_SIGNATURE",
          failure_code: null,
          created_at: nowIso(),
          updated_at: nowIso(),
          dispatch_committed_at: null,
          grant: null,
          type,
          details: { revision: null, policy_hash: null, transaction_hash: null },
        } as StoredStatus["status"],
      });
      return finish(200, generated);
    }

    if (method === "POST" && path === "/v1/submit-intent") {
      const body = (rawBody ?? {}) as Record<string, unknown>;
      const correlationId = String(body.correlation_id ?? "");
      const intent = intents.get(correlationId);
      if (!intent) return fail(404, "intent_not_found", "No generated intent with that correlation_id", "request");
      if (intent.status === "SUCCESS") {
        return finish(202, statuses.get(correlationId)?.status);
      }
      if (!body.signed_data) return fail(400, "invalid_request", "signed_data is required");
      intent.status = "SUCCESS";
      let details: Record<string, unknown>;
      if (intent.type === "agent_create") {
        const grantBody = intent.body.grant as { label?: string; expires_at?: string } | undefined;
        details = {
          revision: 1,
          policy_hash: `mock_policy_hash_${intent.agentId}`,
          transaction_hash: `mock_tx_${intent.correlationId}`,
          agent_id: intent.agentId,
          grant: grantBody
            ? { grant_id: `grant_${intent.agentId}`, label: grantBody.label ?? "grant", credential_type: "token" }
            : null,
          grant_install: grantBody ? "installed" : null,
        };
      } else if (intent.type === "grant_issue") {
        details = {
          grant: {
            grant_id: `grant_${intent.agentId}_${++counter}`,
            label: String(intent.body.label ?? ""),
            credential_type: "token",
            status: "ACTIVE",
            expires_at: intent.body.expires_at ?? null,
            created_at: nowIso(),
            revoked_at: null,
          },
        };
      } else {
        details = { revision: 1, policy_hash: "mock_policy_hash", transaction_hash: `mock_tx_${intent.correlationId}` };
      }
      const response = {
        correlation_id: correlationId,
        agent_id: intent.agentId,
        status: "SUCCESS",
        failure_code: null,
        created_at: nowIso(),
        updated_at: nowIso(),
        dispatch_committed_at: nowIso(),
        grant: null,
        type: intent.type,
        details,
      } as StoredStatus["status"];
      statuses.set(correlationId, { status: response });
      return finish(202, response);
    }

    if (method === "GET" && path === "/v1/status") {
      const correlationId = url.searchParams.get("correlation_id") ?? "";
      const entry = statuses.get(correlationId);
      if (!entry) return fail(404, "not_found", `Unknown correlation_id ${correlationId}`);
      if (entry.resolveOnRead) {
        entry.resolveOnRead = false;
        entry.status.status = "SUCCESS";
        entry.status.updated_at = nowIso();
        entry.status.dispatch_committed_at = nowIso();
      }
      return finish(200, entry.status);
    }

    // ── Agent-scoped routes ──────────────────────────────────────────────────
    const scopeMatch = /^\/v1\/agents\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (!scopeMatch) return fail(404, "not_found", `No mock route for ${method} ${path}`);
    const scopedAgentId = decodeURIComponent(scopeMatch[1] ?? "");
    const tail = scopeMatch[2] ?? "";
    if (scopedAgentId !== agentId) return fail(404, "agent_not_found", `Unknown agent ${scopedAgentId}`);

    if (method === "GET" && tail === "") return finish(200, agentView());
    if (method === "GET" && tail === "policy") return finish(200, policyView());
    if (method === "GET" && tail === "balances") return finish(200, balancesView(url.searchParams));
    if (method === "GET" && tail === "grants") {
      return finish(200, {
        data: [
          {
            grant_id: "grant_mock_0001",
            label: "mock grant",
            credential_type: "token",
            status: "ACTIVE",
            created_at: nowIso(),
            expires_at: null,
            revoked_at: null,
          },
        ],
      });
    }
    if (method === "GET" && tail === "operations") {
      const key = url.searchParams.get("idempotency_key") ?? "";
      const matches = [...statuses.values()]
        .filter((s) => s.idempotencyKey === key)
        .map((s) => ({
          correlation_id: s.status.correlation_id,
          type: s.status.type,
          status: s.status.status,
        }));
      return finish(200, { data: matches, retired: [] });
    }

    // ── Funding: one-time deposit address ────────────────────────────────────
    if (method === "POST" && tail === "deposit") {
      if (idempotencyKey === null) {
        return fail(400, "idempotency_key_required", "Idempotency-Key is required for deposits");
      }
      const bodyText = JSON.stringify(rawBody);
      const idem = checkIdempotency(path, idempotencyKey, bodyText);
      if (idem.kind === "conflict") {
        return fail(409, "idempotency_conflict", "Idempotency-Key reused with a different body");
      }
      if (idem.kind === "missing") {
        return fail(400, "idempotency_key_required", "Idempotency-Key is required for deposits");
      }
      if (idem.kind === "replay") return finish(idem.statusCode, idem.body);
      const body = (rawBody ?? {}) as Record<string, unknown>;
      const correlationId = nextId("dep");
      const response = statusResponse(
        "deposit",
        {
          deposit_address: `0xmock${createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 36)}`,
          memo: null,
          min_amount: body.amount ?? "0",
          expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
          refund_to: `wallet_${agentId}.near`,
          origin_asset: body.origin_asset ?? null,
          destination_asset: body.destination_asset ?? body.origin_asset ?? null,
        },
        "PENDING_DEPOSIT",
        correlationId,
      );
      statuses.set(correlationId, { status: response as StoredStatus["status"], idempotencyKey });
      const statusCode = 202;
      cacheWrite(idem.cacheKey, idem.bodyHash, statusCode, response);
      return finish(statusCode, response);
    }

    // ── Live/dry money actions ───────────────────────────────────────────────
    if (method === "POST" && (tail === "swap" || tail === "transfer" || tail === "withdraw")) {
      const endpoint = tail as "swap" | "transfer" | "withdraw";
      const body = (rawBody ?? {}) as Record<string, unknown>;
      const dry = body.dry === true;
      if (!dry && endpoint !== "swap" && !hasGrantToken) {
        return fail(403, "agent_grant_required", "A grant token is required for this action", "grant");
      }
      if (endpoint === "swap" && !dry && !hasGrantToken) {
        return fail(403, "agent_grant_required", "A grant token is required for this action", "grant");
      }
      if (endpoint === "withdraw" && dry && !hasGrantToken) {
        return fail(403, "agent_grant_required", "A grant token is required for withdrawal previews", "grant");
      }

      if (endpoint === "withdraw" && dry) {
        const idem = checkIdempotency(path, idempotencyKey, JSON.stringify(rawBody));
        if (idem.kind === "missing") {
          return fail(400, "idempotency_key_required", "Idempotency-Key is required for withdrawal previews");
        }
        if (idem.kind === "conflict") {
          return fail(409, "idempotency_conflict", "Idempotency-Key reused with a different body");
        }
        if (idem.kind === "replay") return finish(idem.statusCode, idem.body);
        try {
          const quote = buildQuote(
            "withdraw",
            String(body.asset ?? ""),
            String(body.asset ?? ""),
            String(body.amount ?? ""),
            body.min_amount_out as string | undefined,
          );
          cacheWrite(idem.cacheKey, idem.bodyHash, 200, quote);
          return finish(200, quote);
        } catch (error) {
          return fail(400, "unsupported_token", String(error), "request");
        }
      }

      if (dry) {
        if (endpoint !== "swap") return fail(400, "invalid_request", "dry is only supported for swap and withdraw here");
        try {
          const quote = buildQuote(
            "swap",
            String(body.origin_asset ?? ""),
            String(body.destination_asset ?? ""),
            String(body.amount ?? ""),
            body.min_amount_out as string | undefined,
          );
          return finish(200, quote);
        } catch (error) {
          return fail(400, "unsupported_token", String(error), "request");
        }
      }

      // Live write: idempotency required.
      const bodyText = JSON.stringify(rawBody);
      const idem = checkIdempotency(path, idempotencyKey, bodyText);
      if (idem.kind === "missing") {
        return fail(400, "idempotency_key_required", "Idempotency-Key is required for live money actions");
      }
      if (idem.kind === "conflict") {
        return fail(409, "idempotency_conflict", "Idempotency-Key reused with a different body");
      }
      if (idem.kind === "replay") return finish(idem.statusCode, idem.body);

      const correlationId = nextId("cor");
      let details: Record<string, unknown>;
      let status: string = "SUCCESS";

      if (endpoint === "swap") {
        const originAsset = String(body.origin_asset ?? "");
        const destinationAsset = String(body.destination_asset ?? "");
        const amount = String(body.amount ?? "");
        if (!/^[1-9][0-9]*$/.test(amount)) {
          return fail(400, "invalid_amount", "amount must be a positive atomic-unit integer", "request");
        }
        if (!tokenById.has(originAsset) || !tokenById.has(destinationAsset)) {
          return fail(400, "unsupported_token", "Unknown origin or destination asset", "request");
        }
        const balance = balances.get(originAsset) ?? 0n;
        if (balance < BigInt(amount)) {
          return fail(400, "insufficient_balance", "Insufficient confidential balance", "balance", {
            available_amount: balance.toString(),
          });
        }
        const amountOut = convert(originAsset, destinationAsset, BigInt(amount));
        balances.set(originAsset, balance - BigInt(amount));
        balances.set(destinationAsset, (balances.get(destinationAsset) ?? 0n) + amountOut);
        details = {
          origin_asset: originAsset,
          destination_asset: destinationAsset,
          amount,
          amount_out: amountOut.toString(),
          min_amount_out: body.min_amount_out ?? null,
          confidential: true,
        };
        if (uncertainSwapPending) {
          uncertainSwapPending = false;
          status = "UNCERTAIN";
        }
      } else if (endpoint === "transfer") {
        const asset = String(body.asset ?? "");
        const amount = String(body.amount ?? "");
        if (!/^[1-9][0-9]*$/.test(amount)) {
          return fail(400, "invalid_amount", "amount must be a positive atomic-unit integer", "request");
        }
        const balance = balances.get(asset) ?? 0n;
        if (balance < BigInt(amount)) {
          return fail(400, "insufficient_balance", "Insufficient confidential balance", "balance", {
            available_amount: balance.toString(),
          });
        }
        balances.set(asset, balance - BigInt(amount));
        details = { asset, amount, recipient: body.recipient ?? null, confidential: true };
      } else {
        const asset = String(body.asset ?? "");
        const amount = String(body.amount ?? "");
        if (!/^[1-9][0-9]*$/.test(amount)) {
          return fail(400, "invalid_amount", "amount must be a positive atomic-unit integer", "request");
        }
        const balance = balances.get(asset) ?? 0n;
        if (balance < BigInt(amount)) {
          return fail(400, "insufficient_balance", "Insufficient confidential balance", "balance", {
            available_amount: balance.toString(),
          });
        }
        balances.set(asset, balance - BigInt(amount));
        details = { asset, amount, chain: body.chain ?? null, recipient: body.recipient ?? null };
      }

      const response = statusResponse(endpoint, details, status, correlationId);
      const stored: StoredStatus = {
        status: response as StoredStatus["status"],
        idempotencyKey: idempotencyKey ?? undefined,
        ...(endpoint === "swap" && status === "UNCERTAIN" ? { resolveOnRead: true } : {}),
      };
      statuses.set(correlationId, stored);
      const statusCode = 202;
      const bodyOut = { ...response };
      cacheWrite(idem.cacheKey, idem.bodyHash, statusCode, bodyOut);
      return finish(statusCode, bodyOut);
    }

    return fail(404, "not_found", `No mock route for ${method} ${path}`);
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock server did not bind a TCP port");
  const port = address.port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    agentId,
    apiKey,
    grantToken,
    calls,
    agentCalls(kind, opts) {
      return calls.filter((c) => {
        if (c.method !== "POST") return false;
        if (!c.path.endsWith(`/${kind}`)) return false;
        if (opts?.liveOnly) {
          const b = c.body as { dry?: boolean } | undefined;
          if (b?.dry === true) return false;
        }
        return true;
      });
    },
    getBalance(assetId: string) {
      return (balances.get(assetId) ?? 0n).toString();
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
