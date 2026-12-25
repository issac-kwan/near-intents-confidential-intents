/**
 * Day 1 — inspection: agent view, policy view + usage, balances and grants.
 *
 * Read-only. Needs: NEAR_INTENTS_AGENT_API_KEY, AGENT_ID.
 * Run: pnpm d1:inspect
 */
import { ownerClient } from "../src/client.js";
import { parseEnv, required } from "../src/env.js";

async function main() {
  const env = parseEnv();
  const api = ownerClient(env);
  const agentId = required(env.AGENT_ID, "AGENT_ID");

  const [agent, policyView, balances, grants] = await Promise.all([
    api.getAgent(agentId),
    api.getPolicy(agentId),
    api.getBalances(agentId),
    api.listGrants(agentId),
  ]);

  console.log(
    JSON.stringify(
      {
        agent: {
          id: agent.id,
          name: agent.name,
          status: agent.status,
          owner: agent.owner,
          wallet: agent.wallet,
        },
        policy: {
          status: policyView.status,
          revision: policyView.revision,
          policy_hash: policyView.policy_hash,
          applied_at: policyView.applied_at,
          provider_policy_synced: policyView.provider_policy_synced,
          cooldowns: policyView.cooldowns,
          usage: policyView.usage,
          policy: policyView.policy,
        },
        balances: balances.balances,
        grants: grants.map((g) => ({
          grant_id: g.grant_id,
          label: g.label,
          credential_type: g.credential_type,
          issued_at: g.issued_at,
          expires_at: g.expires_at,
          revoked_at: g.revoked_at,
          revoked_reason: g.revoked_reason,
        })),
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
