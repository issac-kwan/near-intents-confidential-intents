import type { Env } from "./env.js";
import { required } from "./env.js";
import { ownerClient } from "./client.js";

/**
 * Read-only agent inspection shared by `pnpm d1:inspect` and the local Day 3 dashboard.
 * Never returns the partner API key, owner key or grant token values.
 */
export async function inspectAgent(env: Env) {
  const api = ownerClient(env);
  const agentId = required(env.AGENT_ID, "AGENT_ID");

  const [agent, policyView, balances, grants] = await Promise.all([
    api.getAgent(agentId),
    api.getPolicy(agentId),
    api.getBalances(agentId),
    api.listGrants(agentId),
  ]);

  return {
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
  };
}

export type InspectView = Awaited<ReturnType<typeof inspectAgent>>;
