/**
 * Generates a fresh dedicated NEAR owner keypair for live Day 1 scripts.
 *
 * The private key is written only to `.env` (mode 0600, gitignored) and is never printed.
 * The account is an implicit NEAR account: the 64-char hex account ID is derived from the
 * ed25519 public key. It must hold a tiny amount of NEAR (e.g. 0.01 NEAR) before the API
 * can use its FullAccess key. Owner intents themselves are gasless (the API sponsors gas).
 *
 * Run: pnpm d1:new-owner
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { KeyPair, type KeyPairString } from "near-api-js";
import { loadOwner } from "../src/signing.js";

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const envFile = argValue("--env-file") ?? process.env.AGENT_ENV_FILE ?? ".env";
const force = process.argv.includes("--force");
const skipRpc = process.argv.includes("--no-rpc");
const rpcUrl = process.env.NEAR_RPC_URL ?? "https://free.rpc.fastnear.com";

function envValue(lines: string[], key: string): string | undefined {
  const line = lines.find((l) => l.startsWith(`${key}=`));
  const value = line?.slice(key.length + 1).trim();
  return value ? value : undefined;
}

function setEnvValue(lines: string[], key: string, value: string): string[] {
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) {
    lines[idx] = `${key}=${value}`;
    return lines;
  }
  return [...lines, `${key}=${value}`];
}

async function checkOnChain(accountId: string, publicKey: string): Promise<void> {
  if (skipRpc) return;
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "d1-new-owner",
        method: "query",
        params: {
          request_type: "view_access_key",
          finality: "final",
          account_id: accountId,
          public_key: publicKey,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json()) as {
      result?: { permission?: unknown };
      error?: { cause?: { name?: string }; message?: string; data?: string };
    };
    if (body.error) {
      const detail = JSON.stringify(body.error);
      if (/UNKNOWN_ACCOUNT|does not exist|unknown account/i.test(detail)) {
        console.log("\nOn-chain: NOT ACTIVE YET.");
        console.log("  Send a tiny amount of NEAR (e.g. 0.01 NEAR) to the account ID above from any wallet/exchange.");
        console.log("  That activates the implicit account with this FullAccess key. Then run `pnpm d1:check`.");
      } else {
        console.log(`\nOn-chain: could not verify (${body.error.message ?? detail}); retry with \`pnpm d1:check\`.`);
      }
      return;
    }
    const permission = body.result?.permission;
    if (permission === "FullAccess") {
      console.log("\nOn-chain: ACTIVE — this key is a FullAccess key on the account.");
      console.log("Next: `pnpm d1:check`, then `AGENT_ALLOW_WRITES=true pnpm d1:create-agent`.");
    } else {
      console.log(`\nOn-chain: account exists, but key permission is ${JSON.stringify(permission)} (expected FullAccess).`);
    }
  } catch (error) {
    console.log(`\nOn-chain: could not verify (${error instanceof Error ? error.message : String(error)}).`);
    console.log("  Retry later with `pnpm d1:check`; network errors do not change the key that was generated.");
  }
}

async function showOwnerStatus(lines: string[]): Promise<void> {
  const accountId = envValue(lines, "AGENT_OWNER_ACCOUNT_ID");
  const privateKey = envValue(lines, "AGENT_OWNER_PRIVATE_KEY");
  if (!accountId || !privateKey) {
    throw new Error(`No owner credentials in ${envFile}; run \`pnpm d1:new-owner\` first.`);
  }
  const { keyPair, owner } = loadOwner({ accountId, privateKey });
  const publicKey = keyPair.getPublicKey().toString();
  console.log(`Owner account: ${owner.account_id}`);
  console.log(`Public key: ${publicKey}`);
  await checkOnChain(accountId, publicKey);
}

async function main() {
  if (!existsSync(envFile)) {
    const template = ".env.example";
    const content = existsSync(template) ? readFileSync(template, "utf8") : "";
    writeFileSync(envFile, content, { mode: 0o600 });
  }
  const lines = readFileSync(envFile, "utf8").split(/\r?\n/);
  if (process.argv.includes("--status")) {
    await showOwnerStatus(lines);
    return;
  }
  const existingAccount = envValue(lines, "AGENT_OWNER_ACCOUNT_ID");
  const existingKey = envValue(lines, "AGENT_OWNER_PRIVATE_KEY");
  if ((existingAccount || existingKey) && !force) {
    throw new Error(
      `${envFile} already has owner credentials. Re-run with --force only if you intend to replace the owner key ` +
        "(the previous key will no longer be usable).",
    );
  }

  const keyPair = KeyPair.fromRandom("ed25519");
  const privateKey = keyPair.toString() as KeyPairString;
  const publicKey = keyPair.getPublicKey().toString();
  const accountId = Buffer.from(keyPair.getPublicKey().data).toString("hex");

  let updated = setEnvValue(lines, "AGENT_OWNER_ACCOUNT_ID", accountId);
  updated = setEnvValue(updated, "AGENT_OWNER_PRIVATE_KEY", privateKey);
  const tmp = `${envFile}.tmp-${process.pid}`;
  writeFileSync(tmp, updated.join("\n"), { mode: 0o600 });
  renameSync(tmp, envFile);
  chmodSync(envFile, 0o600);

  console.log("Generated a dedicated NEAR owner key (private key saved only to .env; not printed).");
  console.log(`  env file: ${envFile} (mode 0600, gitignored)`);
  console.log(`  AGENT_OWNER_ACCOUNT_ID=${accountId}`);
  console.log(`  public key: ${publicKey}`);
  console.log("  The private key is in AGENT_OWNER_PRIVATE_KEY in .env — never paste it into chat or commit it.");
  await checkOnChain(accountId, publicKey);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
