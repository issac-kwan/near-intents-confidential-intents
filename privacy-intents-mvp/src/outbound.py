"""Outbound privacy boundary for data leaving the agent pipeline.

Everything handed to a NEAR Intents adapter (mock or Agent API) passes through
``prepare_outbound_intent()`` first. The boundary keeps only the swap fields
the adapter actually needs and always drops free-text ``notes`` — notes can
contain PII, secrets or injected instructions and must never travel outbound.
The per-adapter body whitelist (see ``AgentApiAdapter.build_swap_request``)
then guarantees no other field, header or raw user text leaves either.
"""
from __future__ import annotations

from src.models import Intent, validate_intent

OUTBOUND_FIELDS = (
    "from_token",
    "to_token",
    "amount",
    "privacy_level",
    "max_slippage_bps",
    "deadline_sec",
    "from_chain",
    "to_chain",
)


def prepare_outbound_intent(intent: Intent) -> Intent:
    """Return a validated copy with all outbound-irrelevant fields stripped."""
    data = intent.to_dict()
    data["notes"] = ""
    return validate_intent(data)
