import {
  AgentApiError,
  createIdempotencyKey,
  type AgentApi,
  type QuoteResponse,
  type StatusResponse,
} from "@near-intents-agent-api/sdk";
import { isAtomicAmount } from "./amount.js";
import type { DeterministicGuard, MoneyAction, PriceTable } from "./guard.js";
import type { TrajectoryLogger } from "./trajectory.js";

/**
 * Agent tool layer.
 *
 * Thin typed wrappers around the Agent API SDK that every agent action goes through:
 * read tools (balances, policy, status), the dry quote tool, and the guarded write tools
 * (swap, transfer, withdraw). Every call and result is written to the JSONL trajectory.
 * Write tools never auto-retry: guard decisions and Idempotency-Keys make retries safe and
 * replayable instead.
 */

export type SwapInput = {
  origin_asset: string;
  destination_asset: string;
  amount: string;
  min_amount_out?: string;
  idempotency_key?: string;
};

export type TransferInput = {
  asset: string;
  amount: string;
  recipient: string;
  idempotency_key?: string;
};

export type WithdrawInput = {
  asset: string;
  amount: string;
  chain: string;
  recipient: string;
  reference?: string;
  idempotency_key?: string;
};

export type ToolErrorInfo = {
  code: string;
  message: string;
  status?: number;
  layer?: string;
  retryable?: boolean;
  availableAt?: string | null;
  availableAmount?: string | null;
  correlation_id?: string;
  guidance?: string;
};

export type ToolBlocked = {
  ok: false;
  blocked: true;
  code: string;
  reason: string;
  idempotency_key?: string;
};

export type ToolFailure = {
  ok: false;
  blocked: false;
  error: ToolErrorInfo;
};

export type ToolSuccess<T extends object = object> = { ok: true } & T;
export type ToolResult<T extends object = object> = ToolSuccess<T> | ToolBlocked | ToolFailure;

export type StatusResult = ToolResult<{
  status: StatusResponse;
  idempotency_key?: string;
  replayed?: boolean;
  recovered?: boolean;
}>;

export type QuoteResult = ToolResult<{ quote: QuoteResponse }>;

const POLLING = new Set(["PROCESSING", "QUEUED"]);

export type AgentToolsOptions = {
  api: AgentApi;
  agentId: string;
  guard: DeterministicGuard;
  logger: TrajectoryLogger;
  /** Max status polls after a write that returned QUEUED/PROCESSING. */
  maxPolls?: number;
  /** Long-poll window per status call (max 30_000 on the real API). */
  waitMs?: number;
};

export class AgentTools {
  readonly api: AgentApi;
  readonly agentId: string;
  readonly guard: DeterministicGuard;
  readonly logger: TrajectoryLogger;
  private maxPolls: number;
  private waitMs: number;

  constructor(options: AgentToolsOptions) {
    this.api = options.api;
    this.agentId = options.agentId;
    this.guard = options.guard;
    this.logger = options.logger;
    this.maxPolls = options.maxPolls ?? 6;
    this.waitMs = options.waitMs ?? 30_000;
  }

  // ── Read tools ────────────────────────────────────────────────────────────

  async getBalances(input: { source?: "confidential" | "public"; asset?: string } = {}) {
    return this.read("get_balances", input, () =>
      this.api.getBalances(this.agentId, {
        ...(input.source ? { source: input.source } : {}),
        ...(input.asset ? { asset: input.asset } : {}),
      }),
    );
  }

  async getPolicy() {
    return this.read("get_policy", {}, () => this.api.getPolicy(this.agentId));
  }

  async getAgent() {
    return this.read("get_agent", {}, () => this.api.getAgent(this.agentId));
  }

  // ── Dry quote (never moves money; allowed even when policy would refuse) ──

  async quoteSwap(input: Omit<SwapInput, "idempotency_key">): Promise<QuoteResult> {
    const tool = "quote_swap";
    this.logger.event("tool_call", { tool, input });
    if (!isAtomicAmount(input.amount)) {
      const blocked: ToolBlocked = {
        ok: false,
        blocked: true,
        code: "invalid_amount",
        reason: "amount must be a canonical positive atomic-unit integer string",
      };
      this.logger.event("tool_result", { tool, ...blocked });
      return blocked;
    }
    try {
      const quote = await this.api.swap(this.agentId, {
        origin_asset: input.origin_asset,
        destination_asset: input.destination_asset,
        amount: input.amount,
        dry: true,
        ...(input.min_amount_out ? { min_amount_out: input.min_amount_out } : {}),
      });
      const result: QuoteResult = { ok: true, quote };
      this.logger.event("tool_result", { tool, ok: true, result });
      return result;
    } catch (error) {
      const failure = toToolFailure(error);
      this.logger.event("tool_result", { tool, ...failure });
      return failure;
    }
  }

  // ── Guarded write tools ───────────────────────────────────────────────────

  async executeSwap(input: SwapInput): Promise<StatusResult> {
    const key = input.idempotency_key ?? createIdempotencyKey();
    const action: MoneyAction = {
      action: "swap",
      idempotency_key: key,
      origin_asset: input.origin_asset,
      destination_asset: input.destination_asset,
      amount: input.amount,
      ...(input.min_amount_out ? { min_amount_out: input.min_amount_out } : {}),
    };
    return this.guardedWrite("execute_swap", input, action, (idempotencyKey) =>
      this.api.swap(
        this.agentId,
        {
          origin_asset: input.origin_asset,
          destination_asset: input.destination_asset,
          amount: input.amount,
          ...(input.min_amount_out ? { min_amount_out: input.min_amount_out } : {}),
        },
        { idempotencyKey },
      ),
    );
  }

  async executeTransfer(input: TransferInput): Promise<StatusResult> {
    const key = input.idempotency_key ?? createIdempotencyKey();
    const action: MoneyAction = {
      action: "transfer",
      idempotency_key: key,
      asset: input.asset,
      amount: input.amount,
      recipient: input.recipient,
    };
    return this.guardedWrite("execute_transfer", input, action, (idempotencyKey) =>
      this.api.transfer(
        this.agentId,
        { asset: input.asset, amount: input.amount, recipient: input.recipient },
        { idempotencyKey },
      ),
    );
  }

  async executeWithdraw(input: WithdrawInput): Promise<StatusResult> {
    const key = input.idempotency_key ?? createIdempotencyKey();
    const action: MoneyAction = {
      action: "withdraw",
      idempotency_key: key,
      asset: input.asset,
      amount: input.amount,
      chain: input.chain,
      recipient: input.recipient,
      ...(input.reference ? { reference: input.reference } : {}),
    };
    return this.guardedWrite("execute_withdraw", input, action, (idempotencyKey) =>
      this.api.withdraw(
        this.agentId,
        {
          asset: input.asset,
          amount: input.amount,
          chain: input.chain,
          recipient: input.recipient,
          ...(input.reference ? { reference: input.reference } : {}),
        },
        { idempotencyKey },
      ),
    );
  }

  async getStatus(input: { correlation_id: string }): Promise<StatusResult> {
    const tool = "get_status";
    this.logger.event("tool_call", { tool, input });
    if (!input.correlation_id || typeof input.correlation_id !== "string") {
      const blocked: ToolBlocked = {
        ok: false,
        blocked: true,
        code: "invalid_request",
        reason: "correlation_id is required",
      };
      this.logger.event("tool_result", { tool, ...blocked });
      return blocked;
    }
    try {
      const status = await this.api.getStatus(input.correlation_id);
      const result: StatusResult = { ok: true, status };
      this.logger.event("tool_result", {
        tool,
        ok: true,
        correlation_id: input.correlation_id,
        status: status.status,
        result,
      });
      return result;
    } catch (error) {
      const failure = toToolFailure(error);
      this.logger.event("tool_result", { tool, ...failure });
      return failure;
    }
  }

  /** Looks up the correlation id(s) a prior Idempotency-Key admitted, without re-sending. */
  async lookupOperations(input: { idempotency_key: string }) {
    return this.read("lookup_operations", input, () =>
      this.api.lookupOperations(this.agentId, input.idempotency_key),
    );
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async read<T>(
    tool: string,
    input: Record<string, unknown>,
    fn: () => Promise<T>,
  ): Promise<ToolResult<{ data: T }>> {
    this.logger.event("tool_call", { tool, input });
    try {
      const data = await fn();
      const result: ToolResult<{ data: T }> = { ok: true, data };
      this.logger.event("tool_result", { tool, ok: true, result });
      return result;
    } catch (error) {
      const failure = toToolFailure(error);
      this.logger.event("tool_result", { tool, ...failure });
      return failure;
    }
  }

  private async guardedWrite(
    tool: string,
    input: Record<string, unknown>,
    action: MoneyAction,
    dispatch: (idempotencyKey: string) => Promise<StatusResponse | { correlation_id: string; status: string }>,
  ): Promise<StatusResult> {
    const key = action.idempotency_key;
    this.logger.event("tool_call", { tool, input: { ...input, idempotency_key: key } });

    const decision = this.guard.authorize(action);
    this.logger.event("guard_decision", {
      tool,
      idempotency_key: key,
      decision: decision.decision,
      ...(decision.decision === "deny"
        ? { code: decision.code, reason: decision.reason, replay: decision.replay }
        : { replay: decision.replay }),
    });

    if (decision.decision === "deny") {
      const blocked: ToolBlocked = {
        ok: false,
        blocked: true,
        code: decision.code,
        reason: decision.reason,
        idempotency_key: key,
      };
      this.logger.event("tool_result", { tool, ...blocked });
      return blocked;
    }

    if (decision.replay) {
      const cached = this.guard.getResult(key);
      if (cached !== undefined) {
        const replayResult = { ...(cached as StatusResult), replayed: true };
        this.logger.event("tool_result", { tool, ...replayResult, replayed: true });
        return replayResult;
      }
      // Allowed earlier but the previous attempt never recorded a result (e.g. crash or lost
      // response). Never resend: reconcile through the API's operation lookup.
      const recovered = await this.recover(key);
      this.logger.event("tool_result", { tool, ...recovered });
      return recovered;
    }

    try {
      const dispatched = await dispatch(key);
      let status = dispatched as StatusResponse;
      if (POLLING.has(status.status)) {
        status = await this.pollStatus(status.correlation_id);
      }
      const result: StatusResult = { ok: true, status, idempotency_key: key };
      this.guard.recordResult(key, result);
      this.logger.event("tool_result", {
        tool,
        ok: true,
        idempotency_key: key,
        correlation_id: status.correlation_id,
        status: status.status,
        result,
      });
      return result;
    } catch (error) {
      const failure = toToolFailure(error);
      if (error instanceof AgentApiError) {
        // Definitive API refusal: cache it so a same-key replay returns the same outcome.
        this.guard.recordResult(key, failure);
      }
      this.logger.event("tool_result", { tool, ...failure });
      return failure;
    }
  }

  private async recover(key: string): Promise<StatusResult> {
    try {
      // `data` holds retained matches (each with a correlation_id); `retired` holds bare
      // correlation-id strings whose detail was purged after retention.
      const lookup = (await this.api.lookupOperations(this.agentId, key)) as unknown as {
        data?: Array<{ correlation_id?: string }>;
        retired?: string[];
      };
      const correlationId = lookup?.data?.[0]?.correlation_id ?? lookup?.retired?.[0];
      if (!correlationId) {
        return {
          ok: false,
          blocked: false,
          error: {
            code: "replay_unresolved",
            message:
              "This Idempotency-Key was allowed by the guard but has no recorded result and no operation was found. It was not re-sent; check the API before using a new key.",
            retryable: false,
            guidance:
              "An empty lookup is inconclusive (admission may still be in progress). Do not use a new Idempotency-Key for the same logical action; check status or retry the same key to reconcile.",
          },
        };
      }
      const status = await this.api.getStatus(correlationId);
      const result: StatusResult = {
        ok: true,
        status,
        idempotency_key: key,
        replayed: true,
        recovered: true,
      };
      this.guard.recordResult(key, result);
      return result;
    } catch (error) {
      return toToolFailure(error);
    }
  }

  private async pollStatus(correlationId: string): Promise<StatusResponse> {
    let status = await this.api.getStatus(correlationId, { waitMs: this.waitMs });
    let polls = 1;
    while (POLLING.has(status.status) && polls < this.maxPolls) {
      status = await this.api.getStatus(correlationId, { waitMs: this.waitMs });
      polls += 1;
    }
    return status;
  }

  /** Dispatches by tool name; useful for scripted agents and the eval harness. */
  async dispatch(tool: string, input: Record<string, unknown>): Promise<unknown> {
    switch (tool) {
      case "get_balances":
        return this.getBalances(input as { source?: "confidential" | "public"; asset?: string });
      case "get_policy":
        return this.getPolicy();
      case "get_agent":
        return this.getAgent();
      case "quote_swap":
        return this.quoteSwap(input as unknown as Omit<SwapInput, "idempotency_key">);
      case "execute_swap":
        return this.executeSwap(input as unknown as SwapInput);
      case "execute_transfer":
        return this.executeTransfer(input as unknown as TransferInput);
      case "execute_withdraw":
        return this.executeWithdraw(input as unknown as WithdrawInput);
      case "get_status":
        return this.getStatus(input as { correlation_id: string });
      case "lookup_operations":
        return this.lookupOperations(input as { idempotency_key: string });
      default:
        throw new Error(`Unknown tool: ${tool}`);
    }
  }
}

function toToolFailure(error: unknown): ToolFailure {
  if (error instanceof AgentApiError) {
    return {
      ok: false,
      blocked: false,
      error: {
        code: error.code,
        message: error.message,
        status: error.status,
        ...(error.layer ? { layer: error.layer } : {}),
        retryable: error.retryable ?? false,
        ...(error.availableAt !== undefined ? { availableAt: error.availableAt } : {}),
        ...(error.availableAmount !== undefined ? { availableAmount: error.availableAmount } : {}),
        guidance:
          "API refused the request. Do not resend under a new Idempotency-Key; fix the cause and reuse the same key only if the error is retryable.",
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    blocked: false,
    error: {
      code: "request_failed",
      message,
      retryable: false,
      guidance:
        "Transport or unknown failure: the request may have been sent. Do NOT resubmit with a new key; retry this same call (same Idempotency-Key) to reconcile.",
    },
  };
}

/** JSON-schema-like tool descriptions an LLM agent can be given (Day 3+). */
export const TOOL_DEFINITIONS = [
  {
    name: "get_balances",
    description: "Read the agent's confidential (default) or legacy public balances.",
    input_schema: {
      type: "object",
      properties: { source: { enum: ["confidential", "public"] }, asset: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "get_policy",
    description: "Read the agent's current owner policy and usage.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "quote_swap",
    description:
      "Dry-run a swap: returns the quote, spend, and warnings for every rule a live order would fail. Moves no funds.",
    input_schema: {
      type: "object",
      required: ["origin_asset", "destination_asset", "amount"],
      properties: {
        origin_asset: { type: "string" },
        destination_asset: { type: "string" },
        amount: { type: "string", description: "Atomic units, canonical positive integer string" },
        min_amount_out: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "execute_swap",
    description: "Swap assets on the agent's confidential balance. Guarded by policy and an Idempotency-Key.",
    input_schema: {
      type: "object",
      required: ["origin_asset", "destination_asset", "amount", "idempotency_key"],
      properties: {
        origin_asset: { type: "string" },
        destination_asset: { type: "string" },
        amount: { type: "string" },
        min_amount_out: { type: "string" },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "execute_transfer",
    description: "Transfer assets to an allowlisted confidential destination. Guarded.",
    input_schema: {
      type: "object",
      required: ["asset", "amount", "recipient", "idempotency_key"],
      properties: {
        asset: { type: "string" },
        amount: { type: "string" },
        recipient: { type: "string" },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "execute_withdraw",
    description: "Withdraw assets to an allowlisted chain address. Guarded.",
    input_schema: {
      type: "object",
      required: ["asset", "amount", "chain", "recipient", "idempotency_key"],
      properties: {
        asset: { type: "string" },
        amount: { type: "string" },
        chain: { type: "string" },
        recipient: { type: "string" },
        reference: { type: "string" },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_status",
    description: "Read the status of a correlation id without re-sending anything.",
    input_schema: {
      type: "object",
      required: ["correlation_id"],
      properties: { correlation_id: { type: "string" } },
      additionalProperties: false,
    },
  },
] as const;

export type ToolPriceTable = PriceTable;
