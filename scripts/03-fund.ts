/**
 * Day 1 — step 3: create a one-time deposit address to fund the agent's confidential balance.
 *
 * Needs: AGENT_ALLOW_WRITES=true, AGENT_ID. No grant and no owner signature are required.
 * After this prints a deposit address, send the asset on the indicated chain to that address
 * (include the memo if one is shown), then poll with `pnpm d1:status <correlation_id>`.
 *
 * Run: pnpm d1:fund
 */
import { randomUUID } from "node:crypto";
import { ownerClient } from "../src/client.js";
import { parseEnv, requireWrites, required } from "../src/env.js";
import { readState, writeState } from "../src/state.js";

type DepositKey = { agent_id: string; key: string };

async function main() {
  const env = parseEnv();
  requireWrites(env, "create a deposit address");

  const api = ownerClient(env);
  const agentId = required(env.AGENT_ID, "AGENT_ID");

  // Reuse the same Idempotency-Key across retries: the same key returns the same deposit address.
  let savedKey = readState<DepositKey>(env.AGENT_STATE_DIR, "deposit-key.json");
  if (!savedKey || savedKey.agent_id !== agentId) {
    savedKey = { agent_id: agentId, key: randomUUID() };
    writeState(env.AGENT_STATE_DIR, "deposit-key.json", savedKey);
  }

  const deposit = await api.deposit(
    agentId,
    { origin_asset: env.AGENT_DEPOSIT_ORIGIN_ASSET, amount: env.AGENT_DEPOSIT_AMOUNT },
    { idempotencyKey: savedKey.key },
  );

  const details = deposit.details as Record<string, unknown>;
  writeState(env.AGENT_STATE_DIR, "deposit.json", {
    agent_id: agentId,
    correlation_id: deposit.correlation_id,
    status: deposit.status,
    origin_asset: env.AGENT_DEPOSIT_ORIGIN_ASSET,
    amount: env.AGENT_DEPOSIT_AMOUNT,
    ...details,
    saved_at: new Date().toISOString(),
  });

  console.log(
    JSON.stringify(
      {
        agent_id: agentId,
        correlation_id: deposit.correlation_id,
        status: deposit.status,
        origin_asset: env.AGENT_DEPOSIT_ORIGIN_ASSET,
        amount_atomic: env.AGENT_DEPOSIT_AMOUNT,
        deposit_address: details.deposit_address ?? null,
        memo: details.memo ?? null,
        min_amount: details.min_amount ?? null,
        expires_at: details.expires_at ?? null,
        refund_to: details.refund_to ?? null,
      },
      null,
      2,
    ),
  );

  if (!details.deposit_address) {
    throw new Error("Response had no details.deposit_address — do not send funds; check the API status");
  }
  console.log(
    `\nSend ${env.AGENT_DEPOSIT_AMOUNT} atomic units of ${env.AGENT_DEPOSIT_ORIGIN_ASSET} to ${String(details.deposit_address)}` +
      `${details.memo ? ` with memo ${String(details.memo)}` : ""} before ${String(details.expires_at ?? "expiry")}.`,
  );
  console.log(`Then run: pnpm d1:status ${deposit.correlation_id}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
