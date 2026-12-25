/**
 * Day 1 — step 2: issue a grant token for the agent.
 *
 * The grant token (`ngt_…`) never reaches the API: only its SHA-256 commitment is signed by the
 * owner (NEP-413). The token is stored in state/grant.json (gitignored, mode 0600) and printed
 * once so it can be put in .env as AGENT_GRANT_TOKEN.
 *
 * Needs: AGENT_ALLOW_WRITES=true, owner credentials, AGENT_ID.
 * Run: pnpm d1:issue-grant
 */
import { randomUUID } from "node:crypto";
import { createGrantCredential } from "@near-intents-agent-api/sdk";
import { ownerClient } from "../src/client.js";
import { parseEnv, requireWrites, required } from "../src/env.js";
import { runOwnerIntent } from "../src/owner-flow.js";
import { loadOwner, signNearIntent } from "../src/signing.js";
import { saveGeneratedIntent, writeState, type SavedGrant } from "../src/state.js";

async function main() {
  const env = parseEnv();
  requireWrites(env, "issue a grant");

  const api = ownerClient(env);
  const agentId = required(env.AGENT_ID, "AGENT_ID");
  const { keyPair } = loadOwner({
    accountId: required(env.AGENT_OWNER_ACCOUNT_ID, "AGENT_OWNER_ACCOUNT_ID"),
    privateKey: required(env.AGENT_OWNER_PRIVATE_KEY, "AGENT_OWNER_PRIVATE_KEY"),
  });

  // 1. The backend owns the token; only its commitment is sent to the API and signed.
  const credential = createGrantCredential();
  const label = process.env.AGENT_GRANT_LABEL?.trim() || "confidential-agent runtime";
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  console.log(`Issuing grant "${label}" for agent ${agentId} (expires ${expiresAt})…`);
  const status = await runOwnerIntent(
    api,
    {
      type: "grant_issue",
      agent_id: agentId,
      label,
      credential: credential.commitment,
      expires_at: expiresAt,
    },
    (generated) => signNearIntent(generated, keyPair, { rpcUrl: env.NEAR_RPC_URL }),
    {
      idempotencyKey: randomUUID(),
      save: (generated) => {
        saveGeneratedIntent(env.AGENT_STATE_DIR, generated);
      },
    },
  );

  if (status.status !== "SUCCESS" || status.type !== "grant_issue" || !status.details.grant) {
    throw new Error(
      `grant_issue ended ${status.status}${status.failure_code ? ` (${status.failure_code})` : ""}`,
    );
  }
  const grant = status.details.grant;
  const saved: SavedGrant = {
    agent_id: agentId,
    grant_id: grant.grant_id,
    token: credential.token,
    label: grant.label,
    expires_at: grant.expires_at,
    saved_at: new Date().toISOString(),
  };
  const stateFile = writeState(env.AGENT_STATE_DIR, "grant.json", saved);

  console.log(
    JSON.stringify(
      {
        agent_id: agentId,
        grant_id: grant.grant_id,
        label: grant.label,
        expires_at: grant.expires_at,
        state_file: stateFile,
        // Printed once because this CLI is the only place the token is shown; it is stored in
        // state/grant.json (0600) for the next scripts. Never commit or share it.
        token_shown_once: credential.token,
        next: "Put AGENT_GRANT_TOKEN=<token> in .env, then run `pnpm d1:fund`.",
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
