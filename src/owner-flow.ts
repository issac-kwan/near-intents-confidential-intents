import { setTimeout as sleep } from "node:timers/promises";
import type { AgentApi, StatusResponse } from "@near-intents-agent-api/sdk";

/**
 * Owner-intent plumbing, ported from the official NEAR Intents Agent API examples.
 *
 * Rule 1 — persist before you dispatch: the generated intent (or at least its correlation_id)
 * is saved before the owner signs, so an interrupted session can resume instead of rebuilding.
 * Rule 2 — never resubmit an uncertain operation: poll the original correlation_id.
 */

/** Statuses that mean "still moving" — keep polling. */
export const POLLING_STATUSES = new Set(["PROCESSING", "QUEUED"]);

export async function waitForStatus(
  api: AgentApi,
  correlationId: string,
  options: { signal?: AbortSignal; waitMs?: number } = {},
): Promise<StatusResponse> {
  const signal = options.signal ?? AbortSignal.timeout(180_000);
  const waitMs = Math.min(options.waitMs ?? 30_000, 30_000);
  for (;;) {
    signal.throwIfAborted();
    const status = await api.getStatus(correlationId, { waitMs, signal });
    if (!POLLING_STATUSES.has(status.status)) return status;
    if (waitMs === 0) {
      // Caller asked for non-blocking reads; poll quickly a few times at most.
      await sleep(200, undefined, { signal });
    }
  }
}

export type OwnerIntentRunnerOptions = {
  idempotencyKey: string;
  /** Persist the generated intent before signing. */
  save?: (generated: Awaited<ReturnType<AgentApi["generateIntent"]>>) => Promise<void> | void;
  signal?: AbortSignal;
  /** Set false to only submit and return the initial 202 status without polling. */
  wait?: boolean;
};

export async function runOwnerIntent(
  api: AgentApi,
  request: Parameters<AgentApi["generateIntent"]>[0],
  sign: (generated: Awaited<ReturnType<AgentApi["generateIntent"]>>) => Promise<unknown>,
  options: OwnerIntentRunnerOptions,
): Promise<StatusResponse> {
  const generated = await api.generateIntent(request, { idempotencyKey: options.idempotencyKey });
  await options.save?.(generated);
  const signedData = await sign(generated);
  await api.submitIntent({
    type: generated.type,
    correlation_id: generated.correlation_id,
    signed_data: signedData as never,
  });
  if (options.wait === false) {
    return api.getStatus(generated.correlation_id, { signal: options.signal });
  }
  return waitForStatus(api, generated.correlation_id, { signal: options.signal });
}

/** The agent id of a settled status, or an error naming the failure. */
export function settledAgentId(status: StatusResponse): string {
  if (status.agent_id === null) throw new Error(status.failure_code ?? `${status.type} has no agent`);
  return status.agent_id;
}
