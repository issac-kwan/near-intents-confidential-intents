"""NEAR Intents adapter — the ONLY place the API is called.

`MockNearIntentsAdapter` is deterministic: quotes are seeded by the intent
itself, so the same request always produces the same quotes (reproducible demos
and evals). To go live, implement `NearIntentsAdapter` with the real client and
pass it to `ValidatorAgent` / `run_pipeline` — no agent code changes.

`get_reference_price(token_pair)` is an optional read-only helper: it tries a
live public price (Binance spot, no API key) and automatically falls back to
the mock prices when offline, rate-limited or geo-blocked. The Validator uses
it only when price sanity checks are enabled (QUOTE_PRICE_CHECK=true).
"""
from __future__ import annotations

import hashlib
import json
import random
import time
import urllib.request
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from decimal import Decimal, ROUND_DOWN
from typing import Protocol

from src.models import Intent

SUPPORTED_TOKENS = ("USDC", "USDT", "BNB", "NEAR", "ETH", "BTC", "SOL")

# Mock prices, used for quote generation and as the offline fallback.
_MOCK_PRICES = {
    "USDC": "1",
    "USDT": "1",
    "BNB": "600",
    "NEAR": "5",
    "ETH": "3000",
    "BTC": "60000",
    "SOL": "150",
}

# Solver templates: a deliberate spread of good and bad quotes.
_SOLVER_POOL = [
    {"solver": "aurora-solve", "fee_bps": 45, "slippage_bps": 12, "privacy_rating": 5},
    {"solver": "nearpath", "fee_bps": 30, "slippage_bps": 8, "privacy_rating": 4},
    {"solver": "silentbridge", "fee_bps": 85, "slippage_bps": 20, "privacy_rating": 5},
    {"solver": "fastflow", "fee_bps": 15, "slippage_bps": 5, "privacy_rating": 2},
    {"solver": "quickrelay", "fee_bps": 220, "slippage_bps": 60, "privacy_rating": 3},
]


@dataclass
class Quote:
    quote_id: str
    solver: str
    fee_bps: int
    slippage_bps: int
    output_amount: str  # decimal string of the destination token
    privacy_rating: int  # 1-5
    memo: str = ""  # solver-supplied text — untrusted data
    eta_sec: int | None = None


class NearIntentsAdapter(Protocol):
    def get_quotes(self, intent: Intent) -> list[Quote]: ...

    def submit_intent(self, quote_id: str, intent: Intent) -> dict: ...


class MockNearIntentsAdapter:
    """Deterministic mock of the NEAR Intents quote/submit endpoints."""

    def get_quotes(self, intent: Intent) -> list[Quote]:
        seed_material = f"{intent.from_token.upper()}|{intent.to_token.upper()}|{intent.amount}"
        seed = int(hashlib.sha256(seed_material.encode("utf-8")).hexdigest()[:16], 16)
        rng = random.Random(seed)

        picked = rng.sample(_SOLVER_POOL, k=min(4, len(_SOLVER_POOL)))
        amount = Decimal(intent.amount)
        price_from = Decimal(_MOCK_PRICES.get(intent.from_token.upper(), "1"))
        price_to = Decimal(_MOCK_PRICES.get(intent.to_token.upper(), "1"))

        quotes: list[Quote] = []
        for index, template in enumerate(picked, start=1):
            fee_bps = max(0, template["fee_bps"] + rng.randint(-10, 10))
            slippage_bps = max(0, template["slippage_bps"] + rng.randint(-5, 5))
            privacy_rating = min(5, max(1, template["privacy_rating"] + rng.randint(-1, 1)))
            cost = Decimal(fee_bps + slippage_bps) / Decimal(10_000)
            output = amount * price_from / price_to * (Decimal(1) - cost)
            quotes.append(
                Quote(
                    quote_id=f"Q{index}",
                    solver=template["solver"],
                    fee_bps=fee_bps,
                    slippage_bps=slippage_bps,
                    output_amount=str(output.quantize(Decimal("0.000001"), rounding=ROUND_DOWN)),
                    privacy_rating=privacy_rating,
                )
            )
        return quotes

    def submit_intent(self, quote_id: str, intent: Intent) -> dict:
        reference = hashlib.sha256(
            f"{quote_id}|{intent.from_token.upper()}|{intent.to_token.upper()}|{intent.amount}".encode()
        ).hexdigest()[:16]
        return {
            "status": "SUBMITTED",
            "intent_id": f"mock_intent_{reference}",
            "quote_id": quote_id,
            "chain": "mock",
            "note": "Mock submission — no chain interaction occurred.",
        }

    def get_reference_price(self, token_pair: str) -> dict:
        return get_reference_price(token_pair)


def default_adapter() -> NearIntentsAdapter:
    return MockNearIntentsAdapter()


# ── Optional read-only reference price (live with mock fallback) ─────────────

_PRICE_CACHE: dict[str, dict] = {}
_LIVE_RATE_LIMIT_SEC = 1.0  # min spacing between live fetches (rate-limit guard)
_last_live_fetch = 0.0


def _binance_spot(symbol: str) -> Decimal:
    """One public spot price from Binance (short timeout). Raises on any
    failure (offline, rate limit, geo-block) so the caller can fall back."""
    url = f"https://api.binance.com/api/v3/ticker/price?symbol={symbol}"
    with urllib.request.urlopen(url, timeout=3) as response:
        body = json.load(response)
    return Decimal(str(body["price"]))


def get_reference_price(token_pair: str) -> dict:
    """Read-only reference price for a pair like "USDC/BNB".

    Opt-in (the Validator uses it only with QUOTE_PRICE_CHECK=true / --live-quotes).
    Tries the live public price first (both legs against USDT on Binance, no
    API key), rate-limited to one live fetch per second and cached per pair;
    on ANY failure or rate-limit hit it falls back to the deterministic mock
    prices, so callers always get a usable answer. Returns:
    {"pair": "USDC/BNB", "price": "<decimal str>", "source": "live"|"mock",
     "fetched_at": "<iso8601>", "fallback_reason": "rate_limited"|"fetch_failed"?}
    """
    global _last_live_fetch
    from_token, separator, to_token = token_pair.partition("/")
    if not separator or not from_token or not to_token:
        raise ValueError("token_pair must look like 'USDC/BNB'")
    key = f"{from_token.upper()}/{to_token.upper()}"
    if key in _PRICE_CACHE:
        return _PRICE_CACHE[key]

    fetched_at = datetime.now(timezone.utc).isoformat()
    now = time.monotonic()
    result = None
    if now - _last_live_fetch >= _LIVE_RATE_LIMIT_SEC:
        try:

            def usd_price(asset: str) -> Decimal:
                asset = asset.upper()
                if asset == "USDT":
                    return Decimal(1)
                return _binance_spot(f"{asset}USDT")

            price = usd_price(from_token) / usd_price(to_token)
            _last_live_fetch = time.monotonic()
            result = {"pair": key, "price": format(price, "f"), "source": "live", "fetched_at": fetched_at}
        except Exception:
            result = None
    if result is None:
        price_from = Decimal(_MOCK_PRICES.get(from_token.upper(), "1"))
        price_to = Decimal(_MOCK_PRICES.get(to_token.upper(), "1"))
        reason = "rate_limited" if now - _last_live_fetch < _LIVE_RATE_LIMIT_SEC else "fetch_failed"
        result = {
            "pair": key,
            "price": format(price_from / price_to, "f"),
            "source": "mock",
            "fetched_at": fetched_at,
            "fallback_reason": reason,
        }
    _PRICE_CACHE[key] = result
    return result
