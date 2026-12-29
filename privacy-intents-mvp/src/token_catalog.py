"""Token & network catalog shared by the agents and the adapters.

Single source of truth for supported token symbols, their canonical BNB Chain /
BSC & friends network metadata, symbol aliases, verified preflight asset IDs
and deterministic mock prices. Pure data + helpers: no API calls, no agents
importing agents, no secrets.

Verification labels (honesty first):
- ``verified_preflight`` asset IDs/decimals are pinned from the live public
  ``GET /v1/tokens`` preflight snapshots recorded in ``docs/evidence/`` at the
  repository root (2026-12-25 and 2026-12-27, 266 assets). They are the only
  asset IDs the read-only Agent API adapter will ever send.
- ``MOCK_PRICES`` are deterministic offline numbers used by the mock adapter —
  they are NOT live market data and NOT a price oracle.
- Chain metadata (``bsc`` / ``BNB Chain (BSC)``) is descriptive routing data; a
  validated intent never touches a chain by itself (execution stays dry-run).

BNB Chain / BSC coverage:
- Native ``BNB`` on BSC (verified asset ``nep141:bnb.omdep.near``).
- ``WBNB`` is accepted as an input alias for wrapped BNB and canonicalised to
  ``BNB`` on BSC.
- ``USDT`` on BSC and ``USDC`` on BSC (both verified preflight assets; the
  latter is distinct from ``USDC`` on Base, so chain-qualified intents resolve
  to the right asset ID and decimals).
"""
from __future__ import annotations

from dataclasses import dataclass


class TokenCatalogError(ValueError):
    """Raised when a symbol/chain pair is not supported (fail closed)."""


# ── networks ─────────────────────────────────────────────────────────────────
NETWORKS: dict[str, dict] = {
    "base": {"id": "base", "label": "Base", "short": "Base", "kind": "evm"},
    "bsc": {"id": "bsc", "label": "BNB Chain (BSC)", "short": "BSC", "kind": "evm"},
    "near": {"id": "near", "label": "NEAR", "short": "NEAR", "kind": "near"},
    "eth": {"id": "eth", "label": "Ethereum", "short": "ETH", "kind": "evm"},
    "btc": {"id": "btc", "label": "Bitcoin", "short": "BTC", "kind": "utxo"},
    "sol": {"id": "sol", "label": "Solana", "short": "SOL", "kind": "svm"},
}

# User-facing spellings normalised to a canonical chain id (all lowercase).
CHAIN_ALIASES: dict[str, str] = {
    "bsc": "bsc",
    "bnb": "bsc",
    "bnb chain": "bsc",
    "bnbchain": "bsc",
    "bnb smart chain": "bsc",
    "binance": "bsc",
    "binance smart chain": "bsc",
    "binance-smart-chain": "bsc",
    "base": "base",
    "near": "near",
    "near protocol": "near",
    "eth": "eth",
    "ethereum": "eth",
    "mainnet": "eth",
    "btc": "btc",
    "bitcoin": "btc",
    "sol": "sol",
    "solana": "sol",
}

# ── tokens ──────────────────────────────────────────────────────────────────
# Canonical tokens, in the order used by prompts and policy limits.
CANONICAL_TOKENS: tuple[str, ...] = (
    "USDC",
    "USDT",
    "BNB",
    "NEAR",
    "ETH",
    "BTC",
    "SOL",
)

# Additional user-facing spellings accepted by the Planner / validator.
TOKEN_ALIASES: dict[str, str] = {
    "WBNB": "BNB",  # wrapped BNB on BSC → canonical native BNB on BSC
}

# Every accepted input symbol (canonical + aliases).
SUPPORTED_TOKENS: tuple[str, ...] = CANONICAL_TOKENS + tuple(TOKEN_ALIASES)

# Networks on which each canonical token has a verified preflight asset.
TOKEN_CHAINS: dict[str, tuple[str, ...]] = {
    "USDC": ("base", "bsc"),
    "USDT": ("bsc",),
    "BNB": ("bsc",),
    "NEAR": ("near",),
    "ETH": ("eth",),
    "BTC": ("btc",),
    "SOL": ("sol",),
}

# Chain used when the user does not name one (documented default per token).
DEFAULT_CHAINS: dict[str, str] = {
    "USDC": "base",
    "USDT": "bsc",
    "BNB": "bsc",
    "NEAR": "near",
    "ETH": "eth",
    "BTC": "btc",
    "SOL": "sol",
}

# Deterministic offline mock prices (NOT live market data).
MOCK_PRICES: dict[str, str] = {
    "USDC": "1",
    "USDT": "1",
    "BNB": "600",
    "NEAR": "5",
    "ETH": "3000",
    "BTC": "60000",
    "SOL": "150",
}

EVIDENCE_SNAPSHOT = "docs/evidence/day1-check.txt (GET /v1/tokens, 2026-12-25/27)"
EVIDENCE_PUBLIC = "docs/evidence/day1-public-check.txt (GET /v1/tokens, line 62-66)"


def _asset(
    symbol: str,
    chain: str,
    asset_id: str,
    decimals: int,
    api_symbol: str,
    evidence: str = EVIDENCE_SNAPSHOT,
) -> dict:
    return {
        "symbol": symbol,
        "chain": chain,
        "asset_id": asset_id,
        "decimals": decimals,
        "api_symbol": api_symbol,
        "verification": "verified_preflight",
        "evidence": evidence,
    }


@dataclass(frozen=True)
class VerifiedAsset:
    symbol: str
    chain: str
    asset_id: str
    decimals: int
    api_symbol: str
    verification: str = "verified_preflight"
    evidence: str = EVIDENCE_SNAPSHOT

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "chain": self.chain,
            "chain_label": chain_label(self.chain),
            "asset_id": self.asset_id,
            "decimals": self.decimals,
            "api_symbol": self.api_symbol,
            "verification": self.verification,
            "evidence": self.evidence,
        }


# Verified assets pinned from the public /v1/tokens preflight snapshots.
# Keyed by (canonical symbol, canonical chain).
_ASSETS: dict[tuple[str, str], VerifiedAsset] = {
    ("USDC", "base"): VerifiedAsset(
        "USDC",
        "base",
        "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
        6,
        "USDC",
        evidence=EVIDENCE_PUBLIC,
    ),
    ("USDC", "bsc"): VerifiedAsset(
        "USDC",
        "bsc",
        "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near",
        18,
        "USDC",
        evidence=EVIDENCE_PUBLIC,
    ),
    ("USDT", "bsc"): VerifiedAsset(
        "USDT",
        "bsc",
        "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
        18,
        "USDT",
        evidence=EVIDENCE_PUBLIC,
    ),
    ("BNB", "bsc"): VerifiedAsset(
        "BNB",
        "bsc",
        "nep141:bnb.omdep.near",
        18,
        "BNB",
        evidence=EVIDENCE_PUBLIC,
    ),
    ("NEAR", "near"): VerifiedAsset(
        "NEAR", "near", "nep141:wrap.near", 24, "wNEAR"
    ),
    ("ETH", "eth"): VerifiedAsset(
        "ETH", "eth", "nep141:eth.omft.near", 18, "ETH"
    ),
    ("BTC", "btc"): VerifiedAsset(
        "BTC", "btc", "nep141:btc.omft.near", 8, "BTC"
    ),
    ("SOL", "sol"): VerifiedAsset(
        "SOL", "sol", "nep141:sol.omft.near", 9, "SOL"
    ),
}

# Canonical (symbol, chain) pair for each token's documented default route.
DEFAULT_ASSETS: dict[str, VerifiedAsset] = {
    symbol: _ASSETS[(symbol, DEFAULT_CHAINS[symbol])] for symbol in CANONICAL_TOKENS
}

# All verified BSC preflight assets, cheapest-to-hold order for allowlists.
BSC_PREFLIGHT_ASSETS: tuple[VerifiedAsset, ...] = (
    _ASSETS[("USDT", "bsc")],
    _ASSETS[("USDC", "bsc")],
    _ASSETS[("BNB", "bsc")],
)


def all_verified_assets() -> tuple[VerifiedAsset, ...]:
    """Every pinned preflight asset, in canonical token/chain order."""
    return tuple(
        _ASSETS[(symbol, chain)]
        for symbol in CANONICAL_TOKENS
        for chain in TOKEN_CHAINS[symbol]
    )


# ── symbol normalisation ─────────────────────────────────────────────────────

def canonicalize_known(symbol: object) -> str | None:
    """Return the canonical symbol for a KNOWN token, else None (no raise)."""
    if not isinstance(symbol, str):
        return None
    upper = symbol.strip().upper()
    if not upper:
        return None
    if upper in TOKEN_ALIASES:
        return TOKEN_ALIASES[upper]
    if upper in CANONICAL_TOKENS:
        return upper
    return None


def canonical_symbol(symbol: object) -> str:
    """Return the canonical uppercase symbol for `symbol` (alias-aware)."""
    if not isinstance(symbol, str):
        raise TokenCatalogError("token symbol must be a string")
    upper = symbol.strip().upper()
    if not upper:
        raise TokenCatalogError("token symbol is empty")
    if upper in TOKEN_ALIASES:
        return TOKEN_ALIASES[upper]
    if upper not in CANONICAL_TOKENS:
        raise TokenCatalogError(f"unsupported token symbol: {symbol!r}")
    return upper


def is_alias(symbol: object) -> bool:
    return isinstance(symbol, str) and symbol.strip().upper() in TOKEN_ALIASES


def symbols_matching(raw_token: object) -> tuple[str, ...]:
    """Every input spelling that refers to the same asset as `raw_token`."""
    canonical = canonicalize_known(raw_token)
    if canonical is None:
        return ()
    aliases = tuple(alias for alias, target in TOKEN_ALIASES.items() if target == canonical)
    return (canonical,) + aliases


# ── chain normalisation ──────────────────────────────────────────────────────

def normalize_chain(chain: object) -> str | None:
    """Normalise a user-facing chain name to its canonical id, or None."""
    if not isinstance(chain, str):
        return None
    return CHAIN_ALIASES.get(" ".join(chain.strip().lower().split()))


def chain_label(chain: object) -> str:
    normalized = normalize_chain(chain)
    if normalized is None:
        return ""
    return NETWORKS[normalized]["label"]


def chain_short(chain: object) -> str:
    normalized = normalize_chain(chain)
    if normalized is None:
        return ""
    return NETWORKS[normalized]["short"]


def resolve_chain(symbol: object, chain: object = None) -> str:
    """Canonical chain for a token, honouring an explicit user choice.

    - No chain given: the token's documented default chain.
    - Chain given: must be a known network AND the token must have a verified
      asset on it, otherwise TokenCatalogError (fail closed — never silently
      switch chains).
    """
    token = canonical_symbol(symbol)
    if chain in (None, ""):
        return DEFAULT_CHAINS[token]
    normalized = normalize_chain(chain)
    if normalized is None:
        known = ", ".join(sorted(set(CHAIN_ALIASES)))
        raise TokenCatalogError(f"unknown chain {chain!r}; supported: {known}")
    if normalized not in TOKEN_CHAINS[token]:
        supported = ", ".join(TOKEN_CHAINS[token])
        raise TokenCatalogError(
            f"{token} is not available on {NETWORKS[normalized]['label']}; "
            f"supported chains for {token}: {supported}"
        )
    return normalized


def verified_assets_for_chain(chain: object) -> tuple[VerifiedAsset, ...]:
    """Verified preflight assets on a canonical chain (empty for unknown)."""
    normalized = normalize_chain(chain)
    if normalized is None:
        return ()
    return tuple(
        asset for asset in all_verified_assets() if asset.chain == normalized
    )


def resolve_asset(symbol: object, chain: object = None) -> VerifiedAsset:
    """Verified preflight asset for a (symbol, chain) pair; fails closed."""
    token = canonical_symbol(symbol)
    resolved = resolve_chain(token, chain)
    asset = _ASSETS.get((token, resolved))
    if asset is None:  # pragma: no cover - guarded by TOKEN_CHAINS
        raise TokenCatalogError(f"no verified preflight asset for {token} on {resolved}")
    return asset


def route_label(
    from_token: object,
    to_token: object,
    from_chain: object = None,
    to_chain: object = None,
) -> str:
    """Human-readable route label such as ``USDC (Base) → BNB (BSC)``."""
    try:
        source = resolve_asset(from_token, from_chain)
    except TokenCatalogError:
        source = None
    try:
        destination = resolve_asset(to_token, to_chain)
    except TokenCatalogError:
        destination = None
    source_text = (
        f"{source.symbol} ({chain_short(source.chain)})"
        if source is not None
        else str(from_token).upper()
    )
    dest_text = (
        f"{destination.symbol} ({chain_short(destination.chain)})"
        if destination is not None
        else str(to_token).upper()
    )
    return f"{source_text} → {dest_text}"


def route_chain_pair(
    from_token: object,
    to_token: object,
    from_chain: object = None,
    to_chain: object = None,
) -> tuple[str, str]:
    """Best-effort canonical (from_chain, to_chain) for display; "" if unknown."""
    chains: list[str] = []
    for token, chain in ((from_token, from_chain), (to_token, to_chain)):
        try:
            chains.append(resolve_chain(token, chain))
        except TokenCatalogError:
            chains.append("")
    return chains[0], chains[1]


# ── display / API metadata (secret-free) ─────────────────────────────────────

def catalog_summary() -> list[dict]:
    """Compact token list for /api/config and the web console."""
    return [
        {
            "symbol": symbol,
            "default_chain": DEFAULT_CHAINS[symbol],
            "chains": list(TOKEN_CHAINS[symbol]),
            "aliases": sorted(
                alias for alias, target in TOKEN_ALIASES.items() if target == symbol
            ),
            "verification": "verified_preflight",
        }
        for symbol in CANONICAL_TOKENS
    ]


def catalog_payload() -> dict:
    """Networks + tokens + BSC asset allowlist metadata (never any secret)."""
    return {
        "networks": [
            {
                "id": meta["id"],
                "label": meta["label"],
                "short": meta["short"],
                "kind": meta["kind"],
            }
            for meta in NETWORKS.values()
        ],
        "tokens": catalog_summary(),
        "bsc": {
            "chain": "bsc",
            "label": NETWORKS["bsc"]["label"],
            "verified_preflight_assets": [
                {
                    "symbol": asset.symbol,
                    "asset_id": asset.asset_id,
                    "decimals": asset.decimals,
                    "verification": asset.verification,
                }
                for asset in BSC_PREFLIGHT_ASSETS
            ],
        },
        "verification": {
            "asset_ids": "verified_preflight",
            "mock_prices": "offline_placeholder_not_live",
            "live_prices": False,
        },
    }
