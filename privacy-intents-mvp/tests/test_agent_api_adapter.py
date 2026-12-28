"""Unit tests for the read-only Agent API adapter (src/agent_api_adapter.py)."""
from __future__ import annotations

import json
import os
import unittest
from decimal import Decimal
from unittest import mock

from src import config
from src.agent_api_adapter import (
    AgentApiAdapter,
    AgentApiError,
    OUTBOUND_SWAP_FIELDS,
    TOKEN_REGISTRY,
)
from src.models import Intent, validate_intent
from src.near_intents_adapter import (
    MockNearIntentsAdapter,
    create_adapter,
)


def make_intent(**overrides):
    data = {
        "from_token": "USDC",
        "to_token": "BNB",
        "amount": "100",
        "privacy_level": "high",
        "max_slippage_bps": 50,
        "deadline_sec": 300,
        "notes": "",
    }
    data.update(overrides)
    return validate_intent(data)


def dry_response(**overrides):
    body = {
        "dry": True,
        "type": "swap",
        "quote": {
            "amount_in": "100000000",
            "amount_out": "212000000000000000",
            "min_amount_out": "211000000000000000",
            "amount_in_usd": "100",
            "amount_out_usd": "99.88",
        },
        "spend": {"amount_usd": "100", "budget": {"daily_usd": "500"}},
        "owner_approval": False,
        "fee": {"amount_usd": "0.30", "percent": "0.3"},
        "warnings": [],
    }
    body.update(overrides)
    return body


class FakeTransport:
    def __init__(self, responder):
        self.responder = responder
        self.calls: list[dict] = []

    def request(self, method, url, headers, body, timeout):
        parsed_body = None
        if body is not None:
            parsed_body = json.loads(body.decode("utf-8"))
        call = {
            "method": method,
            "url": url,
            "headers": dict(headers),
            "body": parsed_body,
            "body_bytes": body,
            "timeout": timeout,
        }
        self.calls.append(call)
        result = self.responder(call) if callable(self.responder) else self.responder
        if isinstance(result, Exception):
            raise result
        status, payload = result
        if isinstance(payload, (dict, list)):
            raw = json.dumps(payload).encode("utf-8")
        elif isinstance(payload, str):
            raw = payload.encode("utf-8")
        else:
            raw = payload
        return status, raw


def make_adapter(responder, **overrides):
    transport = FakeTransport(responder)
    kwargs = {
        "api_key": "test-api-key-1234567890",
        "base_url": "https://api.agentsonintents.com",
        "agent_id": "agent_test_1",
        "transport": transport,
        "sleep": lambda _seconds: None,
    }
    kwargs.update(overrides)
    return AgentApiAdapter(**kwargs), transport


TOKENS_PAYLOAD = {
    "data": [
        {
            "asset_id": TOKEN_REGISTRY["USDC"]["asset_id"],
            "symbol": "USDC",
            "decimals": 6,
            "blockchain": "base",
            "price": 1.0,
        },
        {
            "asset_id": TOKEN_REGISTRY["BNB"]["asset_id"],
            "symbol": "BNB",
            "decimals": 18,
            "blockchain": "bsc",
            "price": 500.0,
        },
    ]
}


class AgentApiAdapterSuccessTests(unittest.TestCase):
    def test_default_base_url_and_factory(self):
        adapter = AgentApiAdapter(api_key="k" * 20, agent_id="a")
        self.assertEqual(adapter.base_url, "https://api.agentsonintents.com")
        self.assertEqual(adapter.mode, "agent_api_dry_run")
        self.assertFalse(adapter.live_execution)

    def test_factory_defaults_to_mock_and_supports_agent_api(self):
        self.assertIsInstance(create_adapter(), MockNearIntentsAdapter)
        self.assertIsInstance(create_adapter("mock"), MockNearIntentsAdapter)
        with mock.patch.dict(
            os.environ,
            {
                "NEAR_INTENTS_AGENT_API_KEY": "k" * 20,
                "AGENT_ID": "agent_1",
                "NEAR_INTENTS_AGENT_API_URL": "https://api.agentsonintents.com",
            },
            clear=False,
        ):
            adapter = create_adapter("agent_api")
            self.assertIsInstance(adapter, AgentApiAdapter)
        with self.assertRaises(ValueError):
            create_adapter("not-a-mode")

    def test_dry_swap_success_maps_wire_body_and_quote(self):
        adapter, transport = make_adapter(lambda call: (200, dry_response()))
        intent = make_intent(
            notes="reach me at alice@example.com; api_key=sk-proj-abcdefghijklmnopqrstuvwxyz123456"
        )
        quotes = adapter.get_quotes(intent)
        self.assertEqual(len(quotes), 1)
        quote = quotes[0]
        self.assertEqual(quote.solver, "near-intents-agent-api")
        self.assertEqual(quote.fee_bps, 30)  # 0.3% -> 30 bps
        self.assertEqual(quote.slippage_bps, 47)
        self.assertEqual(Decimal(quote.output_amount), Decimal("0.212"))
        self.assertEqual(quote.privacy_rating, 5)
        self.assertEqual(quote.memo, "")
        self.assertTrue(quote.quote_id.startswith("dry_"))

        self.assertEqual(len(transport.calls), 1)
        call = transport.calls[0]
        self.assertEqual(call["method"], "POST")
        self.assertEqual(
            call["url"], "https://api.agentsonintents.com/v1/agents/agent_test_1/swap"
        )
        # Only whitelisted headers/body keys; no grant token or notes leak.
        self.assertEqual(set(call["headers"]), {"Accept", "Content-Type", "X-API-Key"})
        self.assertEqual(call["headers"]["X-API-Key"], "test-api-key-1234567890")
        self.assertEqual(tuple(call["body"].keys()), OUTBOUND_SWAP_FIELDS)
        self.assertEqual(
            call["body"],
            {
                "origin_asset": TOKEN_REGISTRY["USDC"]["asset_id"],
                "destination_asset": TOKEN_REGISTRY["BNB"]["asset_id"],
                "amount": "100000000",
                "confidential": True,
                "dry": True,
            },
        )
        raw_body = call["body_bytes"].decode("utf-8")
        for forbidden in ("alice@example.com", "sk-proj", "notes", "\"note\"", "grant"):
            self.assertNotIn(forbidden, raw_body)
        self.assertNotIn("test-api-key", call["url"])
        self.assertNotIn("test-api-key", raw_body)

    def test_quote_id_is_deterministic(self):
        first, _ = make_adapter(lambda call: (200, dry_response()))
        second, _ = make_adapter(lambda call: (200, dry_response()))
        intent = make_intent()
        self.assertEqual(
            first.get_quotes(intent)[0].quote_id, second.get_quotes(intent)[0].quote_id
        )

    def test_atomic_conversion_uses_verified_decimals(self):
        def responder(call):
            response = dry_response()
            response["quote"]["amount_in"] = call["body"]["amount"]
            return 200, response

        adapter, transport = make_adapter(responder)
        adapter.get_quotes(make_intent(from_token="NEAR", to_token="USDC", amount="1.5"))
        body = transport.calls[-1]["body"]
        self.assertEqual(body["origin_asset"], TOKEN_REGISTRY["NEAR"]["asset_id"])
        self.assertEqual(body["amount"], str(int(Decimal("1.5") * 10 ** 24)))
        self.assertEqual(body["destination_asset"], TOKEN_REGISTRY["USDC"]["asset_id"])

    def test_whoami_network_tokens_headers_and_cache(self):
        def responder(call):
            if call["url"].endswith("/v1/whoami"):
                return 200, {"api_key_id": "secret-ish-id", "tenant_id": "tenant"}
            if call["url"].endswith("/v1/network"):
                return 200, {"network": "mainnet", "status": {"overall": "operational"}}
            if call["url"].endswith("/v1/tokens"):
                return 200, TOKENS_PAYLOAD
            raise AssertionError(call["url"])

        adapter, transport = make_adapter(responder)
        self.assertTrue(adapter.whoami())
        self.assertEqual(adapter.get_network()["network"], "mainnet")
        tokens = adapter.get_tokens()
        self.assertEqual(len(tokens), 2)
        cached = adapter.get_tokens()
        self.assertEqual(cached, tokens)
        self.assertEqual(len(transport.calls), 3)  # tokens cached

        who = transport.calls[0]
        net = transport.calls[1]
        tok = transport.calls[2]
        self.assertEqual(who["headers"].get("X-API-Key"), "test-api-key-1234567890")
        # Public endpoints do not receive the API key header.
        self.assertNotIn("X-API-Key", net["headers"])
        self.assertNotIn("X-API-Key", tok["headers"])

        summary = adapter.preflight()
        # preflight does not echo whoami identifiers or the API key.
        text = json.dumps(summary)
        self.assertNotIn("secret-ish-id", text)
        self.assertNotIn("test-api-key", text)
        self.assertEqual(summary["execution_mode"], "dry_run_only")
        self.assertFalse(summary["live_execution"])
        self.assertEqual(summary["tokens"], 2)
        self.assertTrue(summary["authenticated"])

    def test_reference_price_uses_public_token_prices(self):
        adapter, transport = make_adapter(lambda call: (200, TOKENS_PAYLOAD))
        result = adapter.get_reference_price("USDC/BNB")
        self.assertEqual(result["source"], "agent_api_tokens")
        self.assertEqual(Decimal(result["price"]), Decimal("1") / Decimal("500"))
        self.assertNotIn("X-API-Key", transport.calls[0]["headers"])

    def test_submit_intent_is_dry_run_only_and_makes_no_http_call(self):
        adapter, transport = make_adapter(lambda call: (200, dry_response()))
        receipt = adapter.submit_intent("dry_abc", make_intent())
        self.assertEqual(transport.calls, [])
        self.assertEqual(receipt["status"], "DRY_RUN_ONLY")
        self.assertEqual(receipt["chain"], "agent-api-dry-run")
        self.assertTrue(receipt["dry_run"])
        self.assertFalse(receipt["live"])
        self.assertEqual(receipt["mode"], "agent_api_dry_run")
        self.assertIn("no live swap", receipt["note"].lower())

    def test_get_quotes_never_sends_grant_token_from_env(self):
        with mock.patch.dict(
            os.environ,
            {
                "NEAR_INTENTS_AGENT_API_KEY": "k" * 20,
                "AGENT_ID": "agent_env",
                "AGENT_GRANT_TOKEN": "ngt_" + "a" * 43,
            },
            clear=False,
        ):
            transport = FakeTransport(lambda call: (200, dry_response()))
            adapter = AgentApiAdapter(
                base_url="https://api.agentsonintents.com", transport=transport
            )
            adapter.get_quotes(make_intent())
        headers = transport.calls[0]["headers"]
        self.assertNotIn("X-Grant-Token", headers)
        self.assertNotIn("x-grant-token", headers)
        self.assertNotIn("ngt_", json.dumps(headers))


class AgentApiAdapterFailureTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")

    def tearDown(self):
        config.set_profile("balanced_defi")

    def test_fails_closed_before_http_on_config_or_intent_errors(self):
        cases = [
            ("missing key", {"api_key": ""}, make_intent()),
            ("missing agent", {"agent_id": ""}, make_intent()),
            ("bad agent id", {"agent_id": "../escape"}, make_intent()),
            ("unsupported token", {}, make_intent(to_token="DOGE")),
            (
                "same token",
                {},
                Intent(
                    from_token="USDC", to_token="USDC", amount="100", privacy_level="high"
                ),
            ),
            ("too precise", {}, make_intent(amount="0.0000001")),
        ]
        for label, overrides, intent in cases:
            with self.subTest(label=label):
                adapter, transport = make_adapter(
                    lambda call: (200, dry_response()), **overrides
                )
                with self.assertRaises(AgentApiError):
                    adapter.get_quotes(intent)
                self.assertEqual(transport.calls, [])

    def test_base_url_validation(self):
        for bad in (
            "http://api.agentsonintents.com",
            "https://user:pass@api.agentsonintents.com",
            "https://api.agentsonintents.com/v1",
            "https://api.agentsonintents.com?x=1",
            "ftp://api.agentsonintents.com",
        ):
            with self.subTest(bad=bad), self.assertRaises(AgentApiError):
                AgentApiAdapter(api_key="k", base_url=bad)
        # Localhost http is allowed for local fake servers only.
        AgentApiAdapter(api_key="k", base_url="http://127.0.0.1:9999")

    def test_malformed_or_refusing_dry_responses_fail_closed(self):
        bad_responses = {
            "warnings": dry_response(
                warnings=[{"code": "policy_action_denied", "detail": "nope"}]
            ),
            "not dry": dry_response(dry=False),
            "wrong type": dry_response(type="withdraw"),
            "missing quote": {k: v for k, v in dry_response().items() if k != "quote"},
            "missing spend": {k: v for k, v in dry_response().items() if k != "spend"},
            "bad owner_approval": dry_response(owner_approval="false"),
            "warnings not list": dry_response(warnings={}),
            "missing amount_out": dry_response(
                quote={"amount_in": "100000000", "min_amount_out": "211000000000000000"}
            ),
            "missing min": dry_response(
                quote={"amount_in": "100000000", "amount_out": "212000000000000000"}
            ),
            "zero out": dry_response(
                quote={
                    "amount_in": "100000000",
                    "amount_out": "0",
                    "min_amount_out": "0",
                }
            ),
            "min above out": dry_response(
                quote={
                    "amount_in": "100000000",
                    "amount_out": "100",
                    "min_amount_out": "101",
                }
            ),
            "echoed input mismatch": dry_response(
                quote={
                    "amount_in": "999",
                    "amount_out": "212000000000000000",
                    "min_amount_out": "211000000000000000",
                }
            ),
            "bad fee": dry_response(fee={"percent": "-1"}),
            "bad fee type": dry_response(fee={"percent": "abc"}),
            "fee bool": dry_response(fee={"percent": True}),
            "fee not object": dry_response(fee="0"),
        }
        for label, payload in bad_responses.items():
            with self.subTest(label=label):
                adapter, _ = make_adapter(lambda call, p=payload: (200, p))
                with self.assertRaises(AgentApiError):
                    adapter.get_quotes(make_intent())

    def test_http_and_transport_errors_fail_closed_without_leaking_key(self):
        scenarios = [
            (400, {"error": {"code": "invalid_request", "message": "bad amount"}}),
            (401, {"error": {"code": "unauthorized", "message": "bad key"}}),
            (500, "not json"),
            (200, "{not json"),
            (200, ""),
            (200, []),
        ]
        for status, payload in scenarios:
            with self.subTest(status=status, payload=payload):
                adapter, _ = make_adapter(lambda call, s=status, p=payload: (s, p))
                with self.assertRaises(AgentApiError) as ctx:
                    adapter.get_quotes(make_intent())
                self.assertNotIn("test-api-key", str(ctx.exception))

        adapter, _ = make_adapter(lambda call: OSError("socket closed"))
        with self.assertRaises(AgentApiError) as ctx:
            adapter.get_quotes(make_intent())
        self.assertIn("network", str(ctx.exception).lower())

    def test_malformed_tokens_list_fails_closed(self):
        for payload in (
            [],
            {"data": "nope"},
            {"data": [{"asset_id": "x", "symbol": "X", "decimals": True}]},
            {"data": [{"asset_id": "x", "symbol": "X", "decimals": -1}]},
            {"data": [{"asset_id": "x", "decimals": 6}]},
        ):
            with self.subTest(payload=payload):
                adapter, _ = make_adapter(lambda call, p=payload: (200, p))
                with self.assertRaises(AgentApiError):
                    adapter.get_tokens()

    def test_validator_fails_closed_when_adapter_raises(self):
        from src.agents.validator import ValidatorAgent

        adapter, _ = make_adapter(lambda call: (403, {"error": {"code": "forbidden"}}))
        result = ValidatorAgent(adapter=adapter).evaluate(make_intent())
        self.assertEqual(result.decision, "reject_all")
        self.assertIsNone(result.submission)
        self.assertIn("failing closed", result.explanation)
        self.assertIn("403", result.explanation)


if __name__ == "__main__":
    unittest.main()
