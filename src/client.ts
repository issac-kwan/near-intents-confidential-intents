import { AgentApi, type AgentApiOptions } from "@near-intents-agent-api/sdk";
import type { Env } from "./env.js";
import { required } from "./env.js";

export { AgentApi };

export type CreateClientOptions = Partial<AgentApiOptions> & {
  apiUrl?: string;
  apiKey?: string;
  grantToken?: string;
};

/**
 * Builds the SDK client. The partner API key never leaves the server process.
 * `api.forGrant(token)` returns a separate client per grant; use that for delegated calls.
 */
export function createClient(options: CreateClientOptions): AgentApi {
  const apiKey = options.apiKey;
  if (!apiKey) throw new Error("NEAR_INTENTS_AGENT_API_KEY is required");
  const baseUrl = options.baseUrl ?? options.apiUrl;
  return new AgentApi({
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(options.grantToken ? { grantToken: options.grantToken } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
}

/** Client for owner-intent calls (create agent, issue grant, ...). */
export function ownerClient(env: Env): AgentApi {
  return createClient({
    apiUrl: env.NEAR_INTENTS_AGENT_API_URL,
    apiKey: required(env.NEAR_INTENTS_AGENT_API_KEY, "NEAR_INTENTS_AGENT_API_KEY"),
  });
}

/** Delegated client carrying the grant token for money actions. */
export function grantClient(env: Env, grantToken = env.AGENT_GRANT_TOKEN): AgentApi {
  return createClient({
    apiUrl: env.NEAR_INTENTS_AGENT_API_URL,
    apiKey: required(env.NEAR_INTENTS_AGENT_API_KEY, "NEAR_INTENTS_AGENT_API_KEY"),
    grantToken: required(grantToken, "AGENT_GRANT_TOKEN"),
  });
}
