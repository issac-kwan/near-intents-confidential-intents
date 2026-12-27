"""Unit tests for the NEAR Intents adapter (src/near_intents_adapter.py)."""
from __future__ import annotations

import unittest
from decimal import Decimal

from src.models import validate_intent
from src.near_intents_adapter import (
    MockNearIntentsAdapter,
    create_adapter,
    default_adapter,
    get_reference_price,
)


def make_intent(**overrides):
    data = {"from_token": "USDC", "to_token": "BNB", "amount": "100"}
    data.update(overrides)
    return validate_intent(data)


class MockAdapterTests(unittest.TestCase):
    def test_mock_is_default_and_labeled(self):
        adapter = default_adapter()
        self.assertIsInstance(adapter, MockNearIntentsAdapter)
        self.assertEqual(adapter.mode, "mock")
        self.assertFalse(adapter.live_execution)
        self.assertIsInstance(create_adapter(), MockNearIntentsAdapter)

    def test_mock_quotes_are_deterministic(self):
        adapter = MockNearIntentsAdapter()
        intent = make_intent()
        first = adapter.get_quotes(intent)
        second = adapter.get_quotes(intent)
        self.assertEqual(first, second)
        self.assertEqual([quote.quote_id for quote in first], ["Q1", "Q2", "Q3", "Q4"])
        self.assertTrue(all(Decimal(quote.output_amount) > 0 for quote in first))

    def test_mock_submission_is_explicitly_dry_run(self):
        receipt = MockNearIntentsAdapter().submit_intent("Q1", make_intent())
        self.assertEqual(receipt["status"], "SUBMITTED")
        self.assertEqual(receipt["quote_id"], "Q1")
        self.assertEqual(receipt["chain"], "mock")
        self.assertTrue(receipt["dry_run"])
        self.assertFalse(receipt["live"])
        self.assertEqual(receipt["mode"], "mock")
        self.assertTrue(receipt["intent_id"].startswith("mock_intent_"))
        self.assertIn("no chain interaction", receipt["note"].lower())


class ReferencePriceTests(unittest.TestCase):
    """The reference price is deterministic mock-only (no live oracle)."""

    def test_invalid_pairs_raise(self):
        for pair in ("USDC", "USDC/", "/BNB", "USDC/BNB/C", "", "USDC BNB", None):
            with self.subTest(pair=pair), self.assertRaises(ValueError):
                get_reference_price(pair)

    def test_reference_price_is_offline_mock_and_case_insensitive(self):
        result = get_reference_price("USDC/BNB")
        self.assertEqual(result["source"], "mock")
        self.assertEqual(result["pair"], "USDC/BNB")
        self.assertEqual(Decimal(result["price"]), Decimal(1) / Decimal(600))
        self.assertNotIn("fallback_reason", result)
        self.assertEqual(get_reference_price("usdc/bnb"), result)

    def test_unknown_tokens_fall_back_to_one_but_are_labeled_mock(self):
        result = get_reference_price("USDC/DOGE")
        self.assertEqual(result["source"], "mock")
        self.assertEqual(Decimal(result["price"]), Decimal(1))

    def test_no_live_oracle_remains(self):
        import src.near_intents_adapter as adapter_module

        self.assertFalse(hasattr(adapter_module, "_binance_spot"))
        self.assertFalse(hasattr(adapter_module, "urllib"))


if __name__ == "__main__":
    unittest.main()
