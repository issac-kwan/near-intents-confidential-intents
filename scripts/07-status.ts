/**
 * Follow one correlation id (deposit, swap, grant, …).
 *
 * Usage:
 *   pnpm d1:status <correlation_id>          one read
 *   pnpm d1:status <correlation_id> --wait   long-poll until it stops moving (≤ 3 min)
 *
 * Read-only. Needs: NEAR_INTENTS_AGENT_API_KEY.
 */
import { ownerClient } from "../src/client.js";
import { parseEnv } from "../src/env.js";
import { waitForStatus } from "../src/owner-flow.js";

async function main() {
  const args = process.argv.slice(2);
  const correlationId = args.find((a) => !a.startsWith("--"));
  const wait = args.includes("--wait");
  if (!correlationId) {
    throw new Error("Usage: pnpm d1:status <correlation_id> [--wait]");
  }

  const env = parseEnv();
  const api = ownerClient(env);
  const status = wait
    ? await waitForStatus(api, correlationId)
    : await api.getStatus(correlationId, { refresh: false });

  console.log(
    JSON.stringify(
      {
        correlation_id: status.correlation_id,
        type: status.type,
        status: status.status,
        failure_code: status.failure_code,
        agent_id: status.agent_id,
        created_at: status.created_at,
        updated_at: status.updated_at,
        dispatch_committed_at: status.dispatch_committed_at,
        details: status.details,
      },
      null,
      2,
    ),
  );

  if (status.status === "UNCERTAIN" || status.status === "NEEDS_REVIEW") {
    console.log(
      "\nNeeds reconciliation: do NOT resubmit with a new Idempotency-Key. Poll this same correlation_id; for NEEDS_REVIEW the API may need `refresh: true` after resolution.",
    );
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
