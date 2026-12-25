import { z } from "zod";

/**
 * Environment schema for the local scripts and the agent.
 *
 * `.env` is loaded by `tsx --env-file-if-exists=.env` (see package.json scripts); this module
 * only validates `process.env`, and never logs secret values.
 */

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const bool = (defaultValue: "true" | "false") =>
  z
    .preprocess(emptyToUndefined, z.enum(["true", "false"]).default(defaultValue))
    .transform((v) => v === "true");

/** Matches the SDK's rule: HTTPS anywhere, plain HTTP only for a loopback host. */
function isAllowedApiUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && loopback);
}

export const EnvSchema = z.object({
  NEAR_INTENTS_AGENT_API_KEY: optionalString,
  NEAR_INTENTS_AGENT_API_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .refine(isAllowedApiUrl, "must be HTTPS, or HTTP on localhost/127.0.0.1/[::1]")
      .default("https://api.agentsonintents.com"),
  ),
  AGENT_OWNER_ACCOUNT_ID: optionalString,
  AGENT_OWNER_PRIVATE_KEY: optionalString,
  AGENT_OWNER_BSC_ADDRESS: optionalString,
  AGENT_ID: optionalString,
  AGENT_GRANT_TOKEN: optionalString,

  AGENT_DEPOSIT_ORIGIN_ASSET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default("nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near"),
  ),
  AGENT_DEPOSIT_AMOUNT: z.preprocess(emptyToUndefined, z.string().default("10000000")),

  AGENT_ORIGIN_ASSET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default("nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near"),
  ),
  AGENT_DESTINATION_ASSET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default("nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near"),
  ),
  AGENT_AMOUNT: z.preprocess(emptyToUndefined, z.string().default("1000000")),
  AGENT_MIN_AMOUNT_OUT: optionalString,

  AGENT_ALLOW_WRITES: bool("false"),
  AGENT_EXECUTE: bool("false"),

  NEAR_RPC_URL: z.preprocess(emptyToUndefined, z.string().url().default("https://free.rpc.fastnear.com")),

  AGENT_STATE_DIR: z.preprocess(emptyToUndefined, z.string().default("state")),
  AGENT_POLICY_PATH: z.preprocess(emptyToUndefined, z.string().default("config/policy.json")),
  TRACE_DIR: z.preprocess(emptyToUndefined, z.string().default("state/traces")),
  AGENT_TRACE_STDOUT: bool("false"),
});

export type Env = z.infer<typeof EnvSchema>;

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  return parsed.data;
}

/** Returns a named value or throws a readable error naming the missing variable. */
export function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is required (see .env.example)`);
  return value;
}

/** Refuses owner-intent writes unless AGENT_ALLOW_WRITES=true. */
export function requireWrites(env: Env, what: string): void {
  if (!env.AGENT_ALLOW_WRITES) {
    throw new Error(`Refusing to ${what}: set AGENT_ALLOW_WRITES=true to allow owner-intent writes`);
  }
}

/** Refuses live money actions unless AGENT_EXECUTE=true. */
export function requireExecute(env: Env, what: string): void {
  if (!env.AGENT_EXECUTE) {
    throw new Error(`Refusing to ${what}: set AGENT_EXECUTE=true to allow live money actions`);
  }
}

export function redactSecrets(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join("[redacted]");
  }
  return out;
}
