/**
 * Token metadata pinned for the demo (USD prices are illustrative snapshots from
 * GET /v1/tokens on 2026-12-25, used only by the guard's USD budget accounting).
 *
 * The live tools refresh decimals from GET /v1/tokens; the guard uses this table
 * (or a caller-supplied table) so its decisions stay deterministic offline.
 */

export type AssetMeta = {
  asset_id: string;
  symbol: string;
  blockchain: string;
  decimals: number;
  /** USD price as a decimal string. */
  price_usd: string;
};

export const ASSETS = {
  usdcBase: {
    asset_id: "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
    symbol: "USDC",
    blockchain: "base",
    decimals: 6,
    price_usd: "0.999736",
  },
  usdtBsc: {
    asset_id: "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
    symbol: "USDT",
    blockchain: "bsc",
    decimals: 18,
    price_usd: "0.999528",
  },
  bnbBsc: {
    asset_id: "nep141:bnb.omdep.near",
    symbol: "BNB",
    blockchain: "bsc",
    decimals: 18,
    price_usd: "474.45",
  },
  usdcBsc: {
    asset_id: "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near",
    symbol: "USDC",
    blockchain: "bsc",
    decimals: 18,
    price_usd: "0.999736",
  },
  wethBase: {
    asset_id: "nep141:base-0x4200000000000000000000000000000000000006.omft.near",
    symbol: "WETH",
    blockchain: "base",
    decimals: 18,
    price_usd: "1618.23",
  },
  wbtcEth: {
    asset_id: "nep141:eth-0x2260fac5e5542a773aa44fbcfedf7c193bc2c599.omft.near",
    symbol: "WBTC",
    blockchain: "eth",
    decimals: 8,
    price_usd: "50561",
  },
} as const satisfies Record<string, AssetMeta>;

export const ASSET_LIST: AssetMeta[] = Object.values(ASSETS);

export function priceTable(assets: readonly AssetMeta[] = ASSET_LIST): Record<string, { usd: string; decimals: number }> {
  return Object.fromEntries(assets.map((a) => [a.asset_id, { usd: a.price_usd, decimals: a.decimals }]));
}
