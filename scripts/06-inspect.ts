/**
 * Day 1 — inspection: agent view, policy view + usage, balances and grants.
 *
 * Read-only. Needs: NEAR_INTENTS_AGENT_API_KEY, AGENT_ID.
 * Run: pnpm d1:inspect
 */
import { parseEnv } from "../src/env.js";
import { inspectAgent } from "../src/inspect.js";

async function main() {
  const view = await inspectAgent(parseEnv());
  console.log(JSON.stringify(view, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
