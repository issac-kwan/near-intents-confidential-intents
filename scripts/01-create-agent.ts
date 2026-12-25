/**
 * Day 1 — step 1: create the agent with one owner signature.
 *
 * Owner flow: generate_intent(agent_create) → persist → owner signs (NEP-366 delegate action) →
 * submit_intent → poll status. The policy signed is `config/policy.json` (strictly validated).
 *
 * Needs: AGENT_ALLOW_WRITES=true, NEAR_INTENTS_AGENT_API_KEY, AGENT_OWNER_ACCOUNT_ID,
 *        AGENT_OWNER_PRIVATE_KEY (any live FullAccess key of a NEAR account).
 * Run: pnpm d1:create-agent
 */
import { randomUUID } from "node:crypto";
import { verifyAgentCreateIntent } from "@near-intents-agent-api/sdk";
import { ownerClient } from "../src/client.js";
import { parseEnv, requireWrites, required } from "../src/env.js";
import { settledAgentId, runOwnerIntent } from "../src/owner-flow.js";
import { asSdkPolicy, loadPolicyFile, policyProblems } from "../src/policy.js";
import { loadOwner, signNearIntent } from "../src/signing.js";
import { saveGeneratedIntent, writeState, type SavedAgent } from "../src/state.js";

async function main() {
  const env = parseEnv();
  requireWrites(env, "create an agent");

  const policy = await loadPolicyFile(env.AGENT_POLICY_PATH);
  if (!policy.confidential) throw new Error("config policy must set confidential: true");
  const blocking = policyProblems(policy);
  if (blocking.length > 0) throw new Error(`Invalid policy: ${blocking.join("; ")}`);

  const api = ownerClient(env);
  const { keyPair, owner } = loadOwner({
    accountId: required(env.AGENT_OWNER_ACCOUNT_ID, "AGENT_OWNER_ACCOUNT_ID"),
    privateKey: required(env.AGENT_OWNER_PRIVATE_KEY, "AGENT_OWNER_PRIVATE_KEY"),
  });
  const who = await api.whoami();
  const name = process.env.AGENT_NAME?.trim() || "Confidential treasury agent";

  console.log(`Creating agent "${name}" for owner ${owner.account_id}…`);
  let savedIntentPath = "";
  const status = await runOwnerIntent(
    api,
    { type: "agent_create", name, owner, policy: asSdkPolicy(policy) },
    async (generated) => {
      // Before signing: the signed policy hash must commit to exactly the previewed policy.
      verifyAgentCreateIntent(generated, { tenantId: who.tenant_id });
      return signNearIntent(generated, keyPair, { rpcUrl: env.NEAR_RPC_URL });
    },
    {
      idempotencyKey: randomUUID(),
      // Persist before signing: an interrupted onboarding can resume from the correlation id.
      save: (generated) => {
        savedIntentPath = saveGeneratedIntent(env.AGENT_STATE_DIR, generated);
      },
    },
  );

  if (status.status !== "SUCCESS") {
    throw new Error(`agent_create ended ${status.status}${status.failure_code ? ` (${status.failure_code})` : ""}`);
  }
  const agentId = settledAgentId(status);
  const agent = await api.getAgent(agentId);

  const saved: SavedAgent = {
    agent_id: agentId,
    correlation_id: status.correlation_id,
    owner_account_id: owner.account_id,
    name,
    policy_path: env.AGENT_POLICY_PATH,
    saved_at: new Date().toISOString(),
  };
  const stateFile = writeState(env.AGENT_STATE_DIR, "agent.json", saved);

  console.log(
    JSON.stringify(
      {
        agent_id: agentId,
        correlation_id: status.correlation_id,
        status: status.status,
        agent_status: agent.status,
        wallet: agent.wallet,
        saved_intent: savedIntentPath,
        state_file: stateFile,
        next: `Put AGENT_ID=${agentId} in .env, then run \`pnpm d1:issue-grant\`.`,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
