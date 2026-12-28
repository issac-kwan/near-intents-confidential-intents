"""Resilience, caching and recorded-failure tests for the read-only Agent API adapter.

Covers the P1/P2 hardening:
- bounded retry/backoff for transient failures (read-only dry quotes only)
- no retry on 4xx / malformed responses / policy warnings
- timeout policy passed through to the transport
- tokens cache TTL + explicit refresh
- local config readiness (no network)
- recorded API failure fixtures (429 / 5xx / malformed / timeout / policy warning)
"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from src.agent_api_adapter import (
    AgentApiAdapter,
    AgentApiError,
    RETRYABLE_STATUS_CODES,
)
from tests.test_agent_api_adapter import (
    FakeTransport,
    TOKENS_PAYLOAD,
    dry_response,
    make_intent,
)

FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "agent_api"


class ScriptedTransport:
    """Returns/raises scripted outcomes in order and records every call."""

    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls: list[dict] = []

    def request(self, method, url, headers, body, timeout):
        self.calls.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers),
                "body": body,
                "timeout": timeout,
            }
        )
        if not self.outcomes:
            raise AssertionError("transport called more times than scripted")
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        status, payload = outcome
        if isinstance(payload, (dict, list)):
            raw = json.dumps(payload).encode("utf-8")
        elif isinstance(payload, str):
            raw = payload.encode("utf-8")
        else:
            raw = payload
        return status, raw


def adapter_with(outcomes, *, sleeps=None, **overrides):
    transport = ScriptedTransport(outcomes)
    recorded = [] if sleeps is None else sleeps
    kwargs = {
        "api_key": "resilience-test-key-123456",
        "base_url": "https://api.agentsonintents.com",
        "agent_id": "agent_test_1",
        "transport": transport,
        "timeout": 7.5,
        "max_attempts": 3,
        "backoff_base": 0.5,
        "backoff_cap": 4.0,
        "sleep": recorded.append,
    }
    kwargs.update(overrides)
    return AgentApiAdapter(**kwargs), transport, recorded


class RetryPolicyTests(unittest.TestCase):
    def test_retries_transient_statuses_with_bounded_backoff(self):
        sleeps: list[float] = []
        adapter, transport, recorded = adapter_with(
            [
                (429, {"error": {"code": "rate_limited", "message": "slow down"}}),
                (503, {"error": {"code": "upstream_unavailable", "message": "try again"}}),
                (200, dry_response()),
            ],
            sleeps=sleeps,
        )
        quotes = adapter.get_quotes(make_intent())
        self.assertEqual(len(quotes), 1)
        self.assertEqual(len(transport.calls), 3)
        self.assertEqual(recorded, [0.5, 1.0])
        # Every attempt respects the configured timeout policy.
        self.assertTrue(all(call["timeout"] == 7.5 for call in transport.calls))

    def test_backoff_is_capped(self):
        adapter, transport, recorded = adapter_with(
            [
                (502, "gateway"),
                (502, "gateway"),
                (200, dry_response()),
            ],
            backoff_base=3.0,
            backoff_cap=4.0,
        )
        adapter.get_quotes(make_intent())
        self.assertEqual(recorded, [3.0, 4.0])

    def test_does_not_retry_4xx_or_policy_warnings(self):
        cases = [
            (400, {"error": {"code": "invalid_request", "message": "bad amount"}}),
            (401, {"error": {"code": "unauthorized", "message": "bad key"}}),
            (403, {"error": {"code": "forbidden", "message": "no"}}),
            (404, {"error": {"code": "not_found", "message": "no"}}),
            (422, {"error": {"code": "unprocessable", "message": "no"}}),
            (200, "{not json"),
            (200, {"dry": True, "type": "swap", "warnings": [{"code": "insufficient_balance"}]}),
        ]
        for status, payload in cases:
            with self.subTest(status=status):
                adapter, transport, recorded = adapter_with([(status, payload)])
                with self.assertRaises(AgentApiError):
                    adapter.get_quotes(make_intent())
                self.assertEqual(len(transport.calls), 1)
                self.assertEqual(recorded, [])

    def test_retryable_status_set_is_explicit(self):
        self.assertIn(429, RETRYABLE_STATUS_CODES)
        self.assertIn(503, RETRYABLE_STATUS_CODES)
        self.assertNotIn(400, RETRYABLE_STATUS_CODES)
        self.assertNotIn(401, RETRYABLE_STATUS_CODES)
        self.assertNotIn(403, RETRYABLE_STATUS_CODES)

    def test_transport_timeout_is_retried_then_fails_closed(self):
        adapter, transport, recorded = adapter_with([TimeoutError("timed out")] * 3)
        with self.assertRaises(AgentApiError) as ctx:
            adapter.get_quotes(make_intent())
        self.assertEqual(len(transport.calls), 3)
        self.assertEqual(recorded, [0.5, 1.0])
        message = str(ctx.exception)
        self.assertIn("network request failed", message)
        self.assertIn("TimeoutError", message)
        self.assertNotIn("resilience-test-key", message)

    def test_retry_succeeds_after_transient_timeout(self):
        adapter, transport, recorded = adapter_with(
            [TimeoutError("timed out"), (200, dry_response())]
        )
        quotes = adapter.get_quotes(make_intent())
        self.assertEqual(len(quotes), 1)
        self.assertEqual(len(transport.calls), 2)
        self.assertEqual(recorded, [0.5])

    def test_invalid_retry_configuration_is_rejected(self):
        for kwargs in (
            {"max_attempts": 0},
            {"max_attempts": 6},
            {"max_attempts": True},
            {"timeout": 0},
            {"timeout": -1},
            {"timeout": True},
            {"backoff_base": -1},
            {"backoff_cap": -1},
            {"tokens_ttl": -1},
        ):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(AgentApiError):
                    AgentApiAdapter(
                        api_key="k" * 20,
                        base_url="https://api.agentsonintents.com",
                        agent_id="agent_1",
                        **kwargs,
                    )


class TokensCacheAndReadinessTests(unittest.TestCase):
    def test_tokens_cache_honors_ttl_and_refresh(self):
        now = [1000.0]
        transport = FakeTransport(lambda call: (200, TOKENS_PAYLOAD))
        adapter = AgentApiAdapter(
            api_key="k" * 20,
            base_url="https://api.agentsonintents.com",
            agent_id="agent_1",
            transport=transport,
            tokens_ttl=300.0,
            clock=lambda: now[0],
        )
        self.assertEqual(len(adapter.get_tokens()), 2)
        self.assertEqual(len(transport.calls), 1)

        now[0] += 299.0
        self.assertEqual(len(adapter.get_tokens()), 2)
        self.assertEqual(len(transport.calls), 1)

        now[0] += 2.0  # TTL expired
        self.assertEqual(len(adapter.get_tokens()), 2)
        self.assertEqual(len(transport.calls), 2)

        # Explicit refresh always re-fetches, even inside the TTL.
        adapter.get_tokens(refresh=True)
        self.assertEqual(len(transport.calls), 3)

    def test_tokens_cache_ttl_zero_always_refreshes(self):
        transport = FakeTransport(lambda call: (200, TOKENS_PAYLOAD))
        adapter = AgentApiAdapter(
            api_key="k" * 20,
            base_url="https://api.agentsonintents.com",
            agent_id="agent_1",
            transport=transport,
            tokens_ttl=0.0,
            clock=lambda: 1234.0,
        )
        adapter.get_tokens()
        adapter.get_tokens()
        self.assertEqual(len(transport.calls), 2)

    def test_readiness_reports_local_config_without_network(self):
        transport = FakeTransport(lambda call: (_ for _ in ()).throw(AssertionError("network")))
        missing = AgentApiAdapter(
            api_key="", base_url="https://api.agentsonintents.com", agent_id="", transport=transport
        )
        state = missing.readiness()
        self.assertFalse(state["ready"])
        self.assertEqual(state["mode"], "agent_api_dry_run")
        self.assertIn("api_key_missing", state["reasons"])
        self.assertIn("agent_id_missing", state["reasons"])
        self.assertEqual(transport.calls, [])

        malformed = AgentApiAdapter(
            api_key="k" * 20,
            base_url="https://api.agentsonintents.com",
            agent_id="../escape",
            transport=transport,
        )
        self.assertIn("agent_id_malformed", malformed.readiness()["reasons"])

        ready = AgentApiAdapter(
            api_key="k" * 20,
            base_url="https://api.agentsonintents.com",
            agent_id="agent_1",
            transport=transport,
        )
        self.assertEqual(
            ready.readiness(),
            {"ready": True, "mode": "agent_api_dry_run", "reasons": []},
        )
        self.assertEqual(transport.calls, [])


class RecordedFailureFixtureTests(unittest.TestCase):
    def test_every_recorded_fixture_fails_closed_as_expected(self):
        fixture_paths = sorted(FIXTURE_DIR.glob("*.json"))
        self.assertGreaterEqual(len(fixture_paths), 4)
        for path in fixture_paths:
            fixture = json.loads(path.read_text(encoding="utf-8"))
            with self.subTest(fixture=fixture["fixture"]):
                if fixture.get("kind") == "timeout":
                    outcome = TimeoutError(fixture.get("error", "timeout"))
                else:
                    outcome = (
                        fixture["status"],
                        fixture["raw_body"] if "raw_body" in fixture else fixture["body"],
                    )
                adapter, transport, recorded = adapter_with([outcome] * generator_attempts(fixture))
                with self.assertRaises(AgentApiError) as ctx:
                    adapter.get_quotes(make_intent())
                message = str(ctx.exception)
                for expected in fixture["expect_error_contains"]:
                    self.assertIn(expected, message)
                self.assertEqual(len(transport.calls), fixture["attempts"])
                if fixture.get("kind") == "timeout" or fixture["status"] in RETRYABLE_STATUS_CODES:
                    self.assertEqual(len(recorded), fixture["attempts"] - 1)
                else:
                    self.assertEqual(recorded, [])
                self.assertNotIn("resilience-test-key", message)


def generator_attempts(fixture: dict) -> int:
    """Return a safe upper bound of transport outcomes to script."""
    return max(1, int(fixture["attempts"]))


if __name__ == "__main__":
    unittest.main()
