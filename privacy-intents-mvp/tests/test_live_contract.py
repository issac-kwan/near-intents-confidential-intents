"""Optional secret-gated live contract test (skipped by default).

This is the only test that touches the real network. It is intentionally
opt-in and READ-ONLY (metadata + dry quote; never a live swap). It never runs
in CI unless explicitly enabled with all credentials configured:

    RUN_LIVE_CONTRACT=1 \\
    NEAR_INTENTS_AGENT_API_KEY=... AGENT_ID=... \\
    python3 -m unittest tests.test_live_contract -v

Set LIVE_CONTRACT_DRY_QUOTE=1 to additionally request a read-only dry quote
(the agent needs a funded confidential balance for a clean warning-free quote).
"""
from __future__ import annotations

import os
import unittest

from src.agent_api_adapter import AgentApiAdapter

LIVE_ENABLED = os.environ.get("RUN_LIVE_CONTRACT", "").strip().lower() in ("1", "true", "yes")
HAS_CREDENTIALS = bool(
    os.environ.get("NEAR_INTENTS_AGENT_API_KEY", "").strip()
    and os.environ.get("AGENT_ID", "").strip()
)


@unittest.skipUnless(
    LIVE_ENABLED and HAS_CREDENTIALS,
    "live contract test is opt-in: set RUN_LIVE_CONTRACT=1 plus Agent API credentials",
)
class LiveContractTests(unittest.TestCase):
    def setUp(self):
        self.adapter = AgentApiAdapter(timeout=20.0, max_attempts=2)

    def test_public_network_and_tokens_metadata(self):
        network = self.adapter.get_network()
        self.assertIsInstance(network, dict)
        tokens = self.adapter.get_tokens()
        self.assertGreater(len(tokens), 0)
        symbols = {item["symbol"] for item in tokens}
        self.assertIn("USDC", symbols)

    def test_authenticated_whoami_and_readiness(self):
        self.assertTrue(self.adapter.readiness()["ready"])
        whoami = self.adapter.whoami()
        self.assertIsInstance(whoami, dict)
        # Never echo the API key, even in failures.
        self.assertNotIn(self.adapter.api_key, repr(whoami))

    @unittest.skipUnless(
        os.environ.get("LIVE_CONTRACT_DRY_QUOTE", "").strip().lower()
        in ("1", "true", "yes"),
        "set LIVE_CONTRACT_DRY_QUOTE=1 to run the funded read-only dry quote",
    )
    def test_read_only_dry_quote(self):
        from src.models import validate_intent

        intent = validate_intent(
            {
                "from_token": "USDC",
                "to_token": "USDT",
                "amount": "0.1",
                "privacy_level": "high",
                "max_slippage_bps": 100,
                "deadline_sec": 300,
            }
        )
        quotes = self.adapter.get_quotes(intent)
        self.assertEqual(len(quotes), 1)
        quote = quotes[0]
        self.assertEqual(quote.solver, "near-intents-agent-api")
        self.assertEqual(quote.privacy_rating, 5)
        receipt = self.adapter.submit_intent(quote.quote_id, intent)
        self.assertEqual(receipt["status"], "DRY_RUN_ONLY")
        self.assertFalse(receipt["live"])


if __name__ == "__main__":
    unittest.main()
