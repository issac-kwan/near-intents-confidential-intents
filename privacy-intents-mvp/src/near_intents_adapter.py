"""NEAR Intents adapter — the ONLY place the API is called.

`MockNearIntentsAdapter` is deterministic: quotes are seeded by the intent
itself, so the same request always produces the same quotes (reproducible demos
and evals). To go live, implement `NearIntentsAdapter` with the real client and
pass it to `ValidatorAgent` / `run_pipeline` — no agent code changes.
"""
from __future__ import annotations

import hashlib
import random
from dataclasses import asdict, dataclass
from decimal import ROUND_DOWN, Decimal
from typing import Protocol

from src.models import Intent

SUPPORTED_TOKENS = ("USDC", "USDT", "BNB", "NEAR", "ETH", "BTC", "SOL")

# Mock prices, only used to produce plausible output_amounts.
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
    output_amount: str  # atomic-free decimal string of the destination token
    privacy_rating: int  # 1-5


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


def default_adapter() -> NearIntentsAdapter:
    return MockNearIntentsAdapter()
