"""A recording adapter wrapper for outbound-boundary assertions.

``SpyAdapter`` forwards every call to a wrapped adapter (mock by default) and
records the exact intent dicts that crossed the adapter boundary. Tests and
boundary evals use it to prove notes/PII/secrets/over-precise amounts never
leak outbound and that submission receipts are explicitly dry-run only.
"""
from __future__ import annotations

from src.models import Intent
from src.near_intents_adapter import MockNearIntentsAdapter, NearIntentsAdapter, Quote


class SpyAdapter:
    def __init__(self, wrapped: NearIntentsAdapter | None = None):
        self.wrapped: NearIntentsAdapter = wrapped or MockNearIntentsAdapter()
        self.quotes_calls: list[dict] = []
        self.submit_calls: list[dict] = []

    @property
    def mode(self) -> str:
        return getattr(self.wrapped, "mode", "mock")

    def get_quotes(self, intent: Intent) -> list[Quote]:
        self.quotes_calls.append(intent.to_dict())
        return self.wrapped.get_quotes(intent)

    def submit_intent(self, quote_id: str, intent: Intent) -> dict:
        self.submit_calls.append({"quote_id": quote_id, "intent": intent.to_dict()})
        return self.wrapped.submit_intent(quote_id, intent)

    def get_reference_price(self, token_pair: str) -> dict:
        getter = getattr(self.wrapped, "get_reference_price", None)
        if getter is None:
            raise AttributeError("wrapped adapter has no get_reference_price")
        return getter(token_pair)
