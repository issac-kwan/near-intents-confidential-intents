/**
 * Day 1 — step 4: dry swap quote (moves no funds, needs no grant).
 *
 * Prints the quote, USD spend against the budget, owner-approval flag and every policy warning
 * the API would raise if this swap were sent live.
 *
 * Needs: NEAR_INTENTS_AGENT_API_KEY, AGENT_ID.
 * Run: pnpm d1:quote
 */
import { isAtomicAmount } from "../src/amount.js";
import { ownerClient } from "../src/client.js";
import { parseEnv, required } from "../src/env.js";

async function main() {
  const env = parseEnv();
  const api = ownerClient(env);
  const agentId = required(env.AGENT_ID, "AGENT_ID");
  if (!isAtomicAmount(env.AGENT_AMOUNT)) {
    throw new Error(`AGENT_AMOUNT must be a canonical atomic-unit integer, got "${env.AGENT_AMOUNT}"`);
  }

  const quote = await api.swap(agentId, {
    origin_asset: env.AGENT_ORIGIN_ASSET,
    destination_asset: env.AGENT_DESTINATION_ASSET,
    amount: env.AGENT_AMOUNT,
    dry: true,
    ...(env.AGENT_MIN_AMOUNT_OUT ? { min_amount_out: env.AGENT_MIN_AMOUNT_OUT } : {}),
  });

  console.log("Dry swap quote (no funds move):");
  console.log(
    JSON.stringify(
      {
        origin_asset: env.AGENT_ORIGIN_ASSET,
        destination_asset: env.AGENT_DESTINATION_ASSET,
        amount: env.AGENT_AMOUNT,
        quote: quote.quote,
        spend: quote.spend,
        owner_approval: quote.owner_approval,
        fee: quote.fee,
        warnings: quote.warnings,
      },
      null,
      2,
    ),
  );

  if (quote.warnings.length > 0) {
    console.log(`\n${quote.warnings.length} warning(s): a live swap would be refused by the API for the reasons above.`);
  } else {
    console.log("\nNo policy warnings. To send it live: set AGENT_EXECUTE=true and run `pnpm d1:swap`.");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
