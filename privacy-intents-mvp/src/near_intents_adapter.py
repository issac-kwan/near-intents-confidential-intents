"""NEAR Intents adapter — the ONLY place the API is called.

`MockNearIntentsAdapter` is deterministic: quotes are seeded by the intent
itself, so the same request always produces the same quotes (reproducible demos
and evals) and is the default. The read-only real Agent API adapter lives in
``src/agent_api_adapter.py`` and is selected explicitly (``--agent-api`` or
``NEAR_INTENTS_ADAPTER=agent_api``); it only ever makes dry-run preview calls.

`get_reference_price(token_pair)` is a deterministic, offline mock reference
price used only when the Validator's price-sanity check is enabled
(QUOTE_PRICE_CHECK=true). It has no live oracle and no network dependency; the
real Agent API adapter exposes a read-only ``/v1/tokens``-based reference
price instead.
"""
from __future__ import annotations

import hashlib
import os
import random
import re
from dataclasses import dataclass
from decimal import Decimal, ROUND_DOWN
from typing import Protocol

from src.models import Intent

SUPPORTED_TOKENS = ("USDC", "USDT", "BNB", "NEAR", "ETH", "BTC", "SOL")

# Mock prices, used for quote generation and for deterministic offline reference
# prices. They are NOT live market data.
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
    mode: str

    def get_quotes(self, intent: Intent) -> list[Quote]: ...

    def submit_intent(self, quote_id: str, intent: Intent) -> dict: ...


class MockNearIntentsAdapter:
    """Deterministic mock of the NEAR Intents quote/submit endpoints."""

    mode = "mock"
    live_execution = False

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
            "dry_run": True,
            "live": False,
            "mode": self.mode,
            "note": "Mock submission — no chain interaction occurred.",
        }

    def get_reference_price(self, token_pair: str) -> dict:
        return get_reference_price(token_pair)


def default_adapter() -> NearIntentsAdapter:
    """Default adapter is always the deterministic mock."""
    return MockNearIntentsAdapter()


def create_adapter(mode: str | None = None) -> NearIntentsAdapter:
    """Build an adapter by explicit mode, env (NEAR_INTENTS_ADAPTER), or mock.

    Supported modes: ``mock`` (default) and ``agent_api`` (read-only dry quotes,
    needs NEAR_INTENTS_AGENT_API_KEY + AGENT_ID). ``agent_api`` never submits a
    live swap.
    """
    resolved = (mode or os.environ.get("NEAR_INTENTS_ADAPTER") or "mock").strip().lower()
    if resolved in ("", "mock"):
        return MockNearIntentsAdapter()
    if resolved in ("agent_api", "agent-api", "agent_api_dry_run"):
        from src.agent_api_adapter import AgentApiAdapter

        return AgentApiAdapter()
    raise ValueError(
        f"unknown adapter mode {resolved!r}; available: mock, agent_api (dry-run only)"
    )


# ── Deterministic offline reference price (mock only — no live oracle) ───────

_PAIR_RE = re.compile(r"^[A-Za-z0-9]+/[A-Za-z0-9]+$")


def get_reference_price(token_pair: str) -> dict:
    """Deterministic mock reference price for a pair like "USDC/BNB".

    This is a seeded/mock sanity benchmark only: it performs no network calls
    and is clearly labelled ``source: "mock"``. For live token metadata, the
    read-only Agent API adapter uses the public ``GET /v1/tokens`` USD prices.
    Returns ``{"pair", "price", "source": "mock"}``; raises ValueError for a
    malformed pair.
    """
    if not isinstance(token_pair, str) or not _PAIR_RE.match(token_pair):
        raise ValueError("token_pair must look like 'USDC/BNB'")
    from_token, to_token = token_pair.split("/")
    key = f"{from_token.upper()}/{to_token.upper()}"
    price_from = Decimal(_MOCK_PRICES.get(from_token.upper(), "1"))
    price_to = Decimal(_MOCK_PRICES.get(to_token.upper(), "1"))
    price = price_from / price_to
    if not price.is_finite() or price <= 0:
        raise ValueError("invalid reference price")
    return {"pair": key, "price": format(price, "f"), "source": "mock"}
