"""Unit tests for the NEAR Intents adapter (src/near_intents_adapter.py)."""
from __future__ import annotations

import io
import json
import time
import unittest
from decimal import Decimal
from unittest import mock

from src import near_intents_adapter as adapter_module
from src.models import validate_intent
from src.near_intents_adapter import MockNearIntentsAdapter, get_reference_price


def make_intent(**overrides):
    data = {"from_token": "USDC", "to_token": "BNB", "amount": "100"}
    data.update(overrides)
    return validate_intent(data)


class FakeResponse:
    def __init__(self, payload):
        self._body = io.BytesIO(json.dumps(payload).encode("utf-8"))

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, *args):
        return self._body.read(*args)


class MockAdapterTests(unittest.TestCase):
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
        self.assertTrue(receipt["intent_id"].startswith("mock_intent_"))
        self.assertIn("no chain interaction", receipt["note"].lower())


class ReferencePriceTests(unittest.TestCase):
    def setUp(self):
        adapter_module._PRICE_CACHE.clear()
        adapter_module._PRICE_CACHE_TS.clear()
        adapter_module._last_live_fetch = 0.0

    def tearDown(self):
        adapter_module._PRICE_CACHE.clear()
        adapter_module._PRICE_CACHE_TS.clear()
        adapter_module._last_live_fetch = 0.0

    def test_invalid_pairs_raise(self):
        for pair in ("USDC", "USDC/", "/BNB", "USDC/BNB/C", "", "USDC BNB", None):
            with self.subTest(pair=pair), self.assertRaises(ValueError):
                get_reference_price(pair)

    def test_live_success_and_cache(self):
        def fake_spot(symbol):
            return {"USDCUSDT": Decimal("1"), "BNBUSDT": Decimal("500")}[symbol]

        with mock.patch.object(adapter_module, "_binance_spot", side_effect=fake_spot) as spot:
            result = get_reference_price("USDC/BNB")
            self.assertEqual(result["source"], "live")
            self.assertEqual(result["pair"], "USDC/BNB")
            self.assertEqual(Decimal(result["price"]), Decimal(1) / Decimal(500))
            self.assertNotIn("fallback_reason", result)
            cached = get_reference_price("usdc/bnb")
            self.assertEqual(cached["source"], "live")
            self.assertEqual(spot.call_count, 2)  # one live fetch of both legs

    def test_fetch_failure_falls_back_then_retries_after_ttl(self):
        with mock.patch.object(
            adapter_module, "_binance_spot", side_effect=OSError("offline")
        ) as spot:
            result = get_reference_price("USDC/BNB")
            self.assertEqual(result["source"], "mock")
            self.assertEqual(result["fallback_reason"], "fetch_failed")
            self.assertEqual(Decimal(result["price"]), Decimal(1) / Decimal(600))
            self.assertEqual(spot.call_count, 1)
            # Fallback is cached for the TTL window.
            again = get_reference_price("USDC/BNB")
            self.assertEqual(again["source"], "mock")
            self.assertEqual(spot.call_count, 1)

        # After the fallback TTL expires a live retry succeeds and replaces the cache.
        adapter_module._PRICE_CACHE_TS["USDC/BNB"] -= adapter_module._FALLBACK_CACHE_TTL_SEC + 1
        adapter_module._last_live_fetch -= adapter_module._LIVE_RATE_LIMIT_SEC + 1
        with mock.patch.object(
            adapter_module, "_binance_spot", side_effect=lambda symbol: Decimal("2")
        ):
            fresh = get_reference_price("USDC/BNB")
            self.assertEqual(fresh["source"], "live")
            self.assertEqual(Decimal(fresh["price"]), Decimal(1))

    def test_rate_limited_fallback_without_calling_upstream(self):
        adapter_module._last_live_fetch = time.monotonic()
        with mock.patch.object(adapter_module, "_binance_spot") as spot:
            result = get_reference_price("USDC/BNB")
            self.assertEqual(result["source"], "mock")
            self.assertEqual(result["fallback_reason"], "rate_limited")
            spot.assert_not_called()

    def test_binance_spot_rejects_malformed_prices(self):
        for payload in (
            {"price": "NaN"},
            {"price": "-1"},
            {"price": "0"},
            {"price": "abc"},
            {"no_price": "1"},
        ):
            with self.subTest(payload=payload):
                with mock.patch.object(
                    adapter_module.urllib.request, "urlopen", return_value=FakeResponse(payload)
                ):
                    with self.assertRaises((ValueError, ArithmeticError, KeyError)):
                        adapter_module._binance_spot("USDCUSDT")


if __name__ == "__main__":
    unittest.main()
