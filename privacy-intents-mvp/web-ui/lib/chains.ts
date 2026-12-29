/**
 * Display helpers for chain ids / token route labels.
 * Canonical ids mirror privacy-intents-mvp/src/token_catalog.py.
 */
const CHAIN_LABELS: Record<string, string> = {
  bsc: "BNB Chain (BSC)",
  base: "Base",
  near: "NEAR",
  eth: "Ethereum",
  btc: "Bitcoin",
  sol: "Solana",
};

const CHAIN_SHORT: Record<string, string> = {
  bsc: "BSC",
  base: "Base",
  near: "NEAR",
  eth: "ETH",
  btc: "BTC",
  sol: "SOL",
};

export function chainLabel(chain: unknown): string {
  if (typeof chain !== "string" || !chain) return "";
  return CHAIN_LABELS[chain.toLowerCase()] ?? chain.toUpperCase();
}

export function chainShort(chain: unknown): string {
  if (typeof chain !== "string" || !chain) return "";
  return CHAIN_SHORT[chain.toLowerCase()] ?? chain.toUpperCase();
}

export function tokenWithChain(token: unknown, chain: unknown): string {
  const symbol = typeof token === "string" ? token : "";
  const short = chainShort(chain);
  return short ? `${symbol} (${short})` : symbol;
}

export function routeFromIntent(intent: {
  from_token?: unknown;
  to_token?: unknown;
  from_chain?: unknown;
  to_chain?: unknown;
} | null | undefined): string {
  if (!intent) return "";
  const from = tokenWithChain(intent.from_token, intent.from_chain);
  const to = tokenWithChain(intent.to_token, intent.to_chain);
  return from && to ? `${from} → ${to}` : from || to;
}

export function chainPairLabel(fromChain: unknown, toChain: unknown): string {
  const from = chainShort(fromChain);
  const to = chainShort(toChain);
  if (from && to) return `${from} → ${to}`;
  return from || to || "";
}

export function isBscChain(chain: unknown): boolean {
  return typeof chain === "string" && chain.toLowerCase() === "bsc";
}
