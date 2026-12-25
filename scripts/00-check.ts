/**
 * Day 1 — step 0: environment and API reachability check.
 *
 * Verifies the partner API key (whoami), the network status, that BSC assets exist in
 * GET /v1/tokens, and that the local policy JSON is valid. Prints nothing secret.
 *
 * Run: pnpm d1:check
 */
import { AgentApiError } from "@near-intents-agent-api/sdk";
import { ASSETS } from "../src/assets.js";
import { ownerClient } from "../src/client.js";
import { parseEnv } from "../src/env.js";
import { loadPolicyFile, policyProblems, policyWarnings } from "../src/policy.js";
import { loadOwner } from "../src/signing.js";

async function main() {
  const env = parseEnv();
  // getNetwork and getTokens are public; the SDK client still requires a non-empty key string.
  const api = ownerClient({
    ...env,
    NEAR_INTENTS_AGENT_API_KEY: env.NEAR_INTENTS_AGENT_API_KEY ?? "public-read-only-placeholder",
  });

  const network = await api.getNetwork();
  console.log("Network:");
  console.log(JSON.stringify(network, null, 2));

  if (env.NEAR_INTENTS_AGENT_API_KEY) {
    const who = await api.whoami();
    console.log("\nWhoami:", JSON.stringify(who));
  } else {
    console.log("\nWhoami: skipped (NEAR_INTENTS_AGENT_API_KEY is not set; copy .env.example to .env)");
  }

  const tokens = await api.getTokens();
  const bsc = tokens.filter((t) => String(t.blockchain ?? "").toLowerCase() === "bsc");
  console.log(`\nTokens: ${tokens.length} total, ${bsc.length} on BSC`);
  for (const wanted of [ASSETS.usdtBsc.asset_id, ASSETS.usdcBsc.asset_id, ASSETS.bnbBsc.asset_id, ASSETS.usdcBase.asset_id]) {
    const t = tokens.find((x) => x.asset_id === wanted);
    console.log(
      `  ${t ? "FOUND  " : "MISSING"} ${wanted} ${t ? `(${t.symbol}, ${t.blockchain}, decimals=${t.decimals}, price=${t.price})` : ""}`,
    );
  }

  const policy = await loadPolicyFile(env.AGENT_POLICY_PATH);
  const problems = policyProblems(policy);
  const warnings = policyWarnings(policy);
  console.log(`\nPolicy: ${env.AGENT_POLICY_PATH}`);
  console.log(`  actions=${JSON.stringify(policy.actions)} assets=${policy.assets === "any" ? "any" : policy.assets.length}`);
  console.log(`  destinations.mode=${policy.destinations.mode} (${policy.destinations.list.length} entries)`);
  console.log(`  budget.daily_usd=${policy.budget.daily_usd} max_actions_per_hour=${policy.max_actions_per_hour}`);
  if (problems.length === 0) console.log("  policy validation: OK");
  else {
    console.log("  policy validation ERRORS:");
    for (const p of problems) console.log(`   - ${p}`);
    process.exitCode = 1;
  }
  if (warnings.length > 0) {
    console.log("  policy notes (allowed, informational):");
    for (const w of warnings) console.log(`   - ${w}`);
  }

  if (env.AGENT_OWNER_ACCOUNT_ID && env.AGENT_OWNER_PRIVATE_KEY) {
    try {
      const { owner } = loadOwner({
        accountId: env.AGENT_OWNER_ACCOUNT_ID,
        privateKey: env.AGENT_OWNER_PRIVATE_KEY,
      });
      console.log(`\nOwner key format: OK (account=${owner.account_id}, public_key=${owner.public_key})`);
    } catch (error) {
      console.log(`\nOwner key format: INVALID — ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  } else {
    console.log("\nOwner key: not set yet (run `pnpm d1:new-owner` to generate a dedicated owner key)");
  }

  console.log("\nNext: generate/fund the owner account, then run `AGENT_ALLOW_WRITES=true pnpm d1:create-agent`.");
}

main().catch((error) => {
  if (error instanceof AgentApiError) {
    console.error(`Agent API error: status=${error.status} code=${error.code} layer=${error.layer} retryable=${error.retryable}`);
    console.error(error.message);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
});
