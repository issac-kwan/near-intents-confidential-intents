"""Tests for the opt-in, capped live confidential-swap executor."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path

from src import telemetry
from src.agent_api_adapter import AgentApiAdapter
from src.audit_store import AuditStore
from src.live_execution import (
    DEFAULT_PRESET_ID,
    DRY_SWAP_FIELDS,
    LIVE_SWAP_FIELDS,
    LiveExecutionError,
    LiveExecutor,
)
from src.near_intents_adapter import MockNearIntentsAdapter
from web import WebApp, make_server

NOW = datetime(2027, 1, 15, 12, 0, 0, tzinfo=timezone.utc).timestamp()


def _json_bytes(payload: object) -> bytes:
    return json.dumps(payload).encode("utf-8")


def dry_response(
    *,
    amount_out: str = "99800000000000000",
    min_out: str = "99000000000000000",
    spend: str | None = "0.1",
    warnings: list | None = None,
    owner_approval: bool = False,
) -> tuple[int, bytes]:
    return (
        200,
        _json_bytes(
            {
                "dry": True,
                "type": "swap",
                "quote": {
                    "amount_in": "100000",
                    "amount_out": amount_out,
                    "min_amount_out": min_out,
                },
                "spend": {
                    "amount_usd": spend,
                    "budget": {
                        "daily_limit_usd": "1",
                        "spent_usd": "0",
                        "remaining_usd": "1",
                    },
                },
                "owner_approval": owner_approval,
                "fee": {"amount_usd": "0.001", "percent": "0.1"},
                "warnings": warnings or [],
            }
        ),
    )


def live_response(
    *,
    correlation_id: str = "op_abc123",
    status: str = "QUEUED",
) -> tuple[int, bytes]:
    return (
        202,
        _json_bytes(
            {
                "correlation_id": correlation_id,
                "agent_id": "agent_test_123",
                "status": status,
                "failure_code": None,
                "created_at": "2027-01-15T12:00:00+00:00",
                "updated_at": "2027-01-15T12:00:00+00:00",
                "dispatch_committed_at": None,
                "grant": {"id": "grant_1", "label": "demo"},
                "type": "swap",
                "details": {"request": {"secret": "should-not-leak"}},
            }
        ),
    )


def status_response(
    *,
    correlation_id: str = "op_abc123",
    status: str = "SUCCESS",
    failure_code: str | None = None,
) -> tuple[int, bytes]:
    return (
        200,
        _json_bytes(
            {
                "correlation_id": correlation_id,
                "agent_id": "agent_test_123",
                "status": status,
                "failure_code": failure_code,
                "created_at": "2027-01-15T12:00:00+00:00",
                "updated_at": "2027-01-15T12:05:00+00:00",
                "dispatch_committed_at": None,
                "grant": {"id": "grant_1", "label": "demo"},
                "type": "swap",
                "details": {"payout_address": "secret-address"},
            }
        ),
    )


def error_doc(
    code: str,
    *,
    status: str = "409",
    detail: str = "refused",
    retryable: bool = False,
    available_at: str | None = None,
    layer: str = "provider",
) -> bytes:
    meta: dict = {"retryable": retryable}
    if available_at:
        meta["available_at"] = available_at
    return _json_bytes(
        {
            "errors": [
                {
                    "status": status,
                    "code": code,
                    "layer": layer,
                    "title": "Refused",
                    "detail": detail,
                    "meta": meta,
                }
            ],
            "meta": {"request_id": "req_upstream"},
        }
    )


class FakeTransport:
    """Scripted transport: responses are a list of tuples, bytes or exceptions."""

    def __init__(self, responses=None, handler=None):
        self.responses = list(responses or [])
        self.handler = handler
        self.calls: list[dict] = []

    def request(self, method, url, headers, body, timeout):
        call = {
            "method": method,
            "url": url,
            "headers": dict(headers),
            "body": body,
            "timeout": timeout,
        }
        self.calls.append(call)
        if self.handler is not None:
            return self.handler(method, url, headers, body)
        if not self.responses:
            raise AssertionError("unexpected transport call")
        item = self.responses.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    def post_calls(self) -> list[dict]:
        return [c for c in self.calls if c["method"] == "POST"]

    def get_calls(self) -> list[dict]:
        return [c for c in self.calls if c["method"] == "GET"]


def call_body(call: dict) -> dict:
    return json.loads(call["body"].decode("utf-8"))


class LiveExecutorTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp.name, "audit.db")
        self.store = AuditStore(self.db_path)
        self.now = NOW
        self.clock = lambda: self.now

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def make_executor(self, transport, **overrides) -> LiveExecutor:
        kwargs = dict(
            audit_store=self.store,
            api_key="test-api-key-should-never-leak",
            grant_token="test-grant-token-should-never-leak",
            agent_id="agent_test_123",
            base_url="https://api.agentsonintents.com",
            transport=transport,
            enabled=True,
            clock=self.clock,
        )
        kwargs.update(overrides)
        return LiveExecutor(**kwargs)

    def get_quote(self, ex: LiveExecutor, transport: FakeTransport, **dry_kwargs) -> dict:
        transport.responses.insert(0, dry_response(**dry_kwargs))
        return ex.quote("", request_id="req-quote")


class LiveExecutorDisabledAndReadinessTests(LiveExecutorTestBase):
    def test_disabled_by_default_and_kill_switch(self):
        transport = FakeTransport()
        ex = LiveExecutor(
            audit_store=self.store,
            api_key="test-api-key-should-never-leak",
            grant_token="test-grant-token-should-never-leak",
            agent_id="agent_test_123",
            transport=transport,
            enabled=False,
            clock=self.clock,
        )
        self.assertFalse(ex.enabled)
        self.assertEqual(
            ex.readiness(), {"enabled": False, "ready": True, "reasons": []}
        )
        cfg = ex.public_config()
        self.assertFalse(cfg["enabled"])
        self.assertEqual(cfg["mode"], "disabled")
        self.assertFalse(cfg["ready"])
        for method in (
            lambda: ex.quote(""),
            lambda: ex.execute("lq_missing", True),
            lambda: ex.status(correlation_id="op_abc123"),
        ):
            with self.assertRaises(LiveExecutionError) as ctx:
                method()
            self.assertEqual(ctx.exception.code, "live_not_enabled")
            self.assertEqual(ctx.exception.http_status, 503)
        self.assertEqual(transport.calls, [])

        killed = LiveExecutor(
            audit_store=self.store,
            api_key="k",
            grant_token="g",
            agent_id="agent_test_123",
            transport=transport,
            enabled=True,
            kill_switch=True,
            clock=self.clock,
        )
        self.assertFalse(killed.enabled)
        self.assertTrue(killed.readiness()["ready"])
        self.assertTrue(killed.public_config()["kill_switch"])
        self.assertEqual(killed.public_config()["mode"], "disabled")

    def test_enabled_readiness_fails_closed_when_misconfigured(self):
        memory_store = AuditStore(":memory:")
        try:
            ex = LiveExecutor(
                audit_store=memory_store,
                api_key="",
                grant_token="",
                agent_id="",
                enabled=True,
                transport=FakeTransport(),
                clock=self.clock,
            )
            state = ex.readiness()
            self.assertTrue(state["enabled"])
            self.assertFalse(state["ready"])
            for reason in (
                "api_key_missing",
                "grant_token_missing",
                "agent_id_missing",
                "audit_store_not_persistent",
            ):
                self.assertIn(reason, state["reasons"])
            cfg = ex.public_config()
            self.assertFalse(cfg["ready"])
            with self.assertRaises(LiveExecutionError) as ctx:
                ex.quote("")
            self.assertEqual(ctx.exception.code, "live_not_ready")
            self.assertEqual(ctx.exception.http_status, 503)
        finally:
            memory_store.close()

        missing_store = LiveExecutor(
            audit_store=None,
            api_key="k",
            grant_token="g",
            agent_id="agent_test_123",
            enabled=True,
            transport=FakeTransport(),
            clock=self.clock,
        )
        self.assertIn("audit_store_missing", missing_store.readiness()["reasons"])

        malformed = LiveExecutor(
            audit_store=self.store,
            api_key="k",
            grant_token="g",
            agent_id="bad agent id!",
            enabled=True,
            transport=FakeTransport(),
            clock=self.clock,
        )
        self.assertIn("agent_id_malformed", malformed.readiness()["reasons"])

    def test_public_config_is_secret_free_and_shows_caps_budget(self):
        ex = self.make_executor(FakeTransport())
        cfg = ex.public_config()
        self.assertTrue(cfg["enabled"])
        self.assertTrue(cfg["ready"])
        self.assertEqual(cfg["mode"], "live")
        self.assertTrue(cfg["confidential"])
        self.assertEqual(cfg["preset"]["id"], DEFAULT_PRESET_ID)
        self.assertEqual(cfg["preset"]["amount_in"], "0.1")
        self.assertEqual(cfg["caps"]["per_tx_usd"], 0.1)
        self.assertEqual(cfg["caps"]["daily_usd"], 1.0)
        self.assertEqual(cfg["caps"]["max_actions_per_hour"], 5)
        self.assertTrue(cfg["caps"]["wallet_single_flight"])
        self.assertEqual(cfg["budget"]["daily_remaining_usd"], 1.0)
        self.assertEqual(cfg["budget"]["actions_remaining_hour"], 5)
        dumped = json.dumps(cfg)
        for secret in (
            "test-api-key-should-never-leak",
            "test-grant-token-should-never-leak",
            "agent_test_123",
            "nep141:",
            "0x833589",
        ):
            self.assertNotIn(secret, dumped)
        self.assertEqual(telemetry.find_sensitive(dumped), [])

    def test_from_env_respects_opt_in_kill_switch_and_validation(self):
        saved = {
            k: os.environ.get(k)
            for k in (
                "MVP_EXECUTION_MODE",
                "MVP_LIVE_SWAP_ENABLED",
                "MVP_LIVE_MAX_TX_USD",
                "MVP_LIVE_DAILY_BUDGET_USD",
                "MVP_LIVE_MAX_ACTIONS_PER_HOUR",
                "MVP_LIVE_QUOTE_TTL_SEC",
            )
        }
        try:
            for k in saved:
                os.environ.pop(k, None)
            os.environ["MVP_EXECUTION_MODE"] = "dry_run_only"
            self.assertFalse(LiveExecutor.from_env(audit_store=self.store).enabled)
            os.environ["MVP_EXECUTION_MODE"] = "live"
            self.assertTrue(LiveExecutor.from_env(audit_store=self.store).enabled)
            os.environ["MVP_LIVE_SWAP_ENABLED"] = "0"
            self.assertFalse(LiveExecutor.from_env(audit_store=self.store).enabled)
            os.environ["MVP_LIVE_SWAP_ENABLED"] = "1"
            os.environ["MVP_LIVE_MAX_TX_USD"] = "0.2"
            os.environ["MVP_LIVE_DAILY_BUDGET_USD"] = "2"
            os.environ["MVP_LIVE_MAX_ACTIONS_PER_HOUR"] = "3"
            os.environ["MVP_LIVE_QUOTE_TTL_SEC"] = "60"
            ex = LiveExecutor.from_env(audit_store=self.store)
            self.assertEqual(ex.max_tx_usd, 0.2)
            self.assertEqual(ex.daily_budget_usd, 2.0)
            self.assertEqual(ex.max_actions_per_hour, 3)
            self.assertEqual(ex.quote_ttl_sec, 60.0)
            os.environ["MVP_EXECUTION_MODE"] = "sometimes"
            with self.assertRaises(ValueError):
                LiveExecutor.from_env(audit_store=self.store)
            os.environ["MVP_EXECUTION_MODE"] = "live"
            os.environ["MVP_LIVE_MAX_TX_USD"] = "-1"
            with self.assertRaises(ValueError):
                LiveExecutor.from_env(audit_store=self.store)
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v


class LiveExecutorQuoteTests(LiveExecutorTestBase):
    def test_dry_quote_contract_uses_api_key_only_and_whitelisted_body(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        self.assertEqual(len(transport.calls), 1)
        call = transport.calls[0]
        self.assertEqual(call["method"], "POST")
        self.assertEqual(
            call["url"], "https://api.agentsonintents.com/v1/agents/agent_test_123/swap"
        )
        self.assertEqual(call["headers"]["X-API-Key"], "test-api-key-should-never-leak")
        self.assertNotIn("X-Grant-Token", call["headers"])
        self.assertNotIn("Idempotency-Key", call["headers"])
        body = call_body(call)
        self.assertEqual(tuple(body), DRY_SWAP_FIELDS)
        self.assertTrue(body["confidential"])
        self.assertTrue(body["dry"])
        self.assertEqual(body["amount"], "100000")
        self.assertEqual(
            body["origin_asset"],
            "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
        )
        self.assertEqual(
            body["destination_asset"],
            "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
        )
        self.assertEqual(quote["mode"], "dry_quote")
        self.assertEqual(quote["preset_id"], DEFAULT_PRESET_ID)
        self.assertEqual(quote["amount_in"], "0.1")
        self.assertEqual(quote["amount_out"], "0.10")
        self.assertEqual(quote["min_amount_out"], "0.10")
        self.assertTrue(quote["executable"])
        self.assertEqual(quote["warnings"], [])
        self.assertEqual(quote["reasons"], [])
        self.assertRegex(quote["quote_id"], r"^lq_[0-9a-f]{16}$")
        self.assertEqual(quote["caps"]["per_tx_usd"], 0.1)
        self.assertEqual(quote["budget"]["daily_remaining_usd"], 1.0)
        dumped = json.dumps(quote)
        for forbidden in (
            "test-api-key-should-never-leak",
            "test-grant-token-should-never-leak",
            "agent_test_123",
            "nep141:",
        ):
            self.assertNotIn(forbidden, dumped)
        self.assertEqual(telemetry.find_sensitive(dumped), [])

    def test_quote_warnings_caps_and_owner_approval_make_quote_non_executable(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        warning = [{"code": "insufficient_balance", "detail": "need funds alice@example.com"}]
        quote = self.get_quote(ex, transport, warnings=warning)
        self.assertFalse(quote["executable"])
        self.assertIn("quote_has_warnings", quote["reasons"])
        self.assertEqual(quote["warnings"][0]["code"], "insufficient_balance")
        self.assertNotIn("alice@example.com", json.dumps(quote))
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-0001")
        self.assertEqual(ctx.exception.code, "live_quote_not_executable")
        self.assertEqual(len(transport.calls), 1)

        over_tx = self.get_quote(ex, transport, spend="0.25")
        self.assertFalse(over_tx["executable"])
        self.assertIn("per_transaction_cap_exceeded", over_tx["reasons"])

        approval = self.get_quote(ex, transport, owner_approval=True)
        self.assertFalse(approval["executable"])
        self.assertIn("owner_approval_required", approval["reasons"])

        no_price = self.get_quote(ex, transport, spend=None)
        self.assertFalse(no_price["executable"])
        self.assertIn("spend_price_unavailable", no_price["reasons"])

    def test_quote_unknown_preset_malformed_and_upstream_errors_fail_closed(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.quote("some_other_preset")
        self.assertEqual(ctx.exception.code, "live_preset_unknown")
        self.assertEqual(ctx.exception.http_status, 400)
        self.assertEqual(transport.calls, [])

        transport.responses.append((200, b"not-json"))
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.quote("")
        self.assertEqual(ctx.exception.code, "live_quote_malformed")
        self.assertEqual(ctx.exception.http_status, 502)

        transport.responses.append(
            (
                409,
                error_doc(
                    "policy_limit_exceeded",
                    detail="budget alice@example.com exceeded",
                    retryable=True,
                    available_at="2027-01-15T12:01:00+00:00",
                ),
            )
        )
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.quote("")
        self.assertEqual(ctx.exception.code, "live_quote_refused")
        self.assertNotIn("alice@example.com", ctx.exception.message)
        self.assertEqual(ctx.exception.retry_after, 60.0)

    def test_expired_quote_is_refused(self):
        transport = FakeTransport()
        ex = self.make_executor(transport, quote_ttl_sec=10)
        quote = self.get_quote(ex, transport)
        self.now += 11
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-0001")
        self.assertEqual(ctx.exception.code, "live_quote_expired")
        self.assertEqual(ctx.exception.http_status, 410)


class LiveExecutorExecuteTests(LiveExecutorTestBase):
    def test_execute_write_ahead_live_contract_and_audit(self):
        observations = {}
        transport = FakeTransport()

        def handler(method, url, headers, body):
            if method == "POST" and body is not None:
                parsed = json.loads(body.decode("utf-8"))
                if parsed.get("dry") is True:
                    return dry_response()
                # During the live dispatch the write-ahead row must exist.
                row = self.store.get_live_action("demo-key-0001")
                observations["row_during_dispatch"] = row
                observations["live_body"] = parsed
                observations["live_headers"] = dict(headers)
                return live_response()
            raise AssertionError("unexpected call")

        transport.handler = handler
        ex = self.make_executor(transport)
        quote = ex.quote("", request_id="req-q")
        result = ex.execute(
            quote["quote_id"], True, idempotency_key="demo-key-0001", request_id="req-live"
        )
        self.assertEqual(observations["row_during_dispatch"]["status"], "PENDING")
        self.assertEqual(
            observations["row_during_dispatch"]["quote_id"], quote["quote_id"]
        )
        self.assertEqual(tuple(observations["live_body"]), LIVE_SWAP_FIELDS)
        self.assertNotIn("dry", observations["live_body"])
        self.assertNotIn("note", observations["live_body"])
        self.assertNotIn("notes", observations["live_body"])
        self.assertTrue(observations["live_body"]["confidential"])
        headers = observations["live_headers"]
        self.assertEqual(headers["X-API-Key"], "test-api-key-should-never-leak")
        self.assertEqual(
            headers["X-Grant-Token"], "test-grant-token-should-never-leak"
        )
        self.assertEqual(headers["Idempotency-Key"], "demo-key-0001")

        self.assertEqual(result["_http_status"], 202)
        self.assertEqual(result["mode"], "live")
        self.assertEqual(result["status"], "QUEUED")
        self.assertEqual(result["action_status"], "SUBMITTED")
        self.assertFalse(result["terminal"])
        self.assertEqual(result["correlation_id"], "op_abc123")
        self.assertEqual(result["idempotency_key"], "demo-key-0001")
        self.assertFalse(result["replayed"])
        self.assertTrue(result["audit_persisted"])
        self.assertRegex(result["audit_ref"], r"^aud_[0-9a-f]{24}$")
        self.assertEqual(len(result["audit_sha256"]), 32)
        self.assertEqual(len(result["audit_entry_hash"]), 32)

        row = self.store.get_live_action("demo-key-0001")
        self.assertEqual(row["status"], "SUBMITTED")
        self.assertEqual(row["upstream_status"], "QUEUED")
        self.assertEqual(row["correlation_id"], "op_abc123")
        self.assertEqual(row["audit_ref"], result["audit_ref"])
        self.assertEqual(row["body_sha256"], self.store.body_sha256(observations["live_body"]))
        self.assertAlmostEqual(row["notional_usd"], 0.1)

        audit = self.store.get_run(result["audit_ref"])
        self.assertEqual(audit["integrity"], "ok")
        self.assertEqual(audit["kind"], "live_swap")
        self.assertEqual(audit["execution_mode"], "live")
        self.assertEqual(audit["decision"], "submitted")
        self.assertEqual(audit["bundle"]["correlation_id"], "op_abc123")
        dumped_bundle = json.dumps(audit["bundle"])
        for forbidden in (
            "test-api-key-should-never-leak",
            "test-grant-token-should-never-leak",
            "agent_test_123",
            "nep141:",
        ):
            self.assertNotIn(forbidden, dumped_bundle)
        self.assertEqual(telemetry.find_sensitive(dumped_bundle), [])

        dumped_result = json.dumps(result)
        self.assertNotIn("test-api-key-should-never-leak", dumped_result)
        self.assertNotIn("test-grant-token-should-never-leak", dumped_result)
        self.assertNotIn("agent_test_123", dumped_result)
        self.assertEqual(telemetry.find_sensitive(dumped_result), [])

    def test_replay_never_resends_and_conflicts_on_different_body(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        transport.responses.append(live_response())
        first = ex.execute(quote["quote_id"], True, idempotency_key="demo-key-0001")
        self.assertEqual(first["correlation_id"], "op_abc123")

        # Replay: no new POST /swap; status poll only.
        transport.calls.clear()
        transport.responses.append(status_response(status="SUCCESS"))
        replay = ex.execute(quote["quote_id"], True, idempotency_key="demo-key-0001")
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["status"], "SUCCESS")
        self.assertEqual(replay["action_status"], "SUCCEEDED")
        self.assertTrue(replay["terminal"])
        self.assertEqual(replay["correlation_id"], "op_abc123")
        self.assertEqual(replay["audit_ref"], first["audit_ref"])
        self.assertEqual(transport.post_calls(), [])
        self.assertEqual(len(transport.get_calls()), 1)
        self.assertIn("/v1/status?", transport.get_calls()[0]["url"])
        self.assertNotIn("X-Grant-Token", transport.get_calls()[0]["headers"])
        row = self.store.get_live_action("demo-key-0001")
        self.assertEqual(row["status"], "SUCCEEDED")
        self.assertEqual(row["upstream_status"], "SUCCESS")

        # Same key with a different canonical body is an idempotency conflict.
        self.store.insert_live_action(
            "demo-key-conflict",
            preset_id=DEFAULT_PRESET_ID,
            body={
                "origin_asset": "different-origin",
                "destination_asset": "different-destination",
                "amount": "1",
                "confidential": True,
            },
            notional_usd=0.1,
            now=self.now,
        )
        quote2 = self.get_quote(ex, transport)
        transport.calls.clear()
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote2["quote_id"], True, idempotency_key="demo-key-conflict")
        self.assertEqual(ctx.exception.code, "idempotency_conflict")
        self.assertEqual(ctx.exception.http_status, 409)
        self.assertEqual(transport.post_calls(), [])

    def test_execute_requires_confirmation_and_valid_key(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], False, idempotency_key="demo-key-0001")
        self.assertEqual(ctx.exception.code, "live_confirmation_required")
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="short")
        self.assertEqual(ctx.exception.code, "live_invalid_idempotency_key")
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute("lq_doesnotexist", True, idempotency_key="demo-key-0001")
        self.assertEqual(ctx.exception.code, "live_quote_invalid")

    def test_caps_hourly_daily_wallet_busy_and_refused_release_budget(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)

        # Hourly cap: quote first, then fill the hour, then execute is refused.
        quote = self.get_quote(ex, transport)
        for i in range(5):
            self.store.insert_live_action(
                f"filler-key-000{i}",
                preset_id=DEFAULT_PRESET_ID,
                body={"origin_asset": "a", "destination_asset": "b", "amount": "1", "confidential": True},
                notional_usd=0.01,
                now=self.now - 60 + i,
            )
            self.store.update_live_action(
                f"filler-key-000{i}", status="SUBMITTED", correlation_id=f"op_fill{i}"
            )
        transport.calls.clear()
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-hourly")
        self.assertEqual(ctx.exception.code, "hourly_action_limit_reached")
        self.assertEqual(ctx.exception.http_status, 409)
        self.assertEqual(transport.post_calls(), [])
        self.assertIsNone(self.store.get_live_action("demo-key-hourly"))

        # Fresh executor/store for the daily budget test.
        self.store.close()
        self.db_path = os.path.join(self.tmp.name, "audit2.db")
        self.store = AuditStore(self.db_path)
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        self.store.insert_live_action(
            "filler-daily-0001",
            preset_id=DEFAULT_PRESET_ID,
            body={"origin_asset": "a", "destination_asset": "b", "amount": "1", "confidential": True},
            notional_usd=0.95,
            now=self.now - 1000,
        )
        self.store.update_live_action(
            "filler-daily-0001", status="SUCCEEDED", correlation_id="op_daily"
        )
        transport.calls.clear()
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-daily")
        self.assertEqual(ctx.exception.code, "daily_budget_exceeded")
        self.assertEqual(transport.post_calls(), [])

        # wallet_busy: single-flight lock held -> 409, no dispatch.
        self.assertTrue(ex._wallet_lock.acquire(blocking=False))
        try:
            with self.assertRaises(LiveExecutionError) as ctx:
                ex.execute(quote["quote_id"], True, idempotency_key="demo-key-busy")
        finally:
            ex._wallet_lock.release()
        self.assertEqual(ctx.exception.code, "wallet_busy")
        self.assertEqual(ctx.exception.http_status, 409)
        self.assertEqual(ctx.exception.retry_after, 1)
        self.assertEqual(transport.post_calls(), [])

        # REFUSED rows release budget (excluded from daily spend).
        self.store.insert_live_action(
            "refused-daily-0001",
            preset_id=DEFAULT_PRESET_ID,
            body={"origin_asset": "a", "destination_asset": "b", "amount": "1", "confidential": True},
            notional_usd=1.0,
            now=self.now - 10,
        )
        self.store.update_live_action("refused-daily-0001", status="REFUSED", error_code="wallet_busy")
        cfg = ex.public_config()
        self.assertAlmostEqual(cfg["budget"]["daily_spent_usd"], 0.95)
        self.assertAlmostEqual(cfg["budget"]["daily_remaining_usd"], 0.05)

    def test_upstream_refusal_is_audited_and_replay_returns_refusal(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        available_at = "2027-01-15T12:00:05+00:00"
        transport.responses.append(
            (
                409,
                error_doc(
                    "wallet_busy",
                    detail="wallet busy",
                    retryable=True,
                    available_at=available_at,
                ),
            )
        )
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-refused")
        self.assertEqual(ctx.exception.code, "wallet_busy")
        self.assertEqual(ctx.exception.http_status, 409)
        self.assertEqual(ctx.exception.retry_after, 5.0)
        self.assertRegex(ctx.exception.audit_ref or "", r"^aud_[0-9a-f]{24}$")

        row = self.store.get_live_action("demo-key-refused")
        self.assertEqual(row["status"], "REFUSED")
        self.assertEqual(row["error_code"], "wallet_busy")
        self.assertEqual(row["audit_ref"], ctx.exception.audit_ref)
        audit = self.store.get_run(row["audit_ref"])
        self.assertEqual(audit["integrity"], "ok")
        self.assertEqual(audit["decision"], "refused")
        self.assertEqual(audit["bundle"]["error_code"], "wallet_busy")

        transport.calls.clear()
        with self.assertRaises(LiveExecutionError) as replay_ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-refused")
        self.assertEqual(replay_ctx.exception.code, "wallet_busy")
        self.assertEqual(transport.post_calls(), [])

        # Refused rows do not consume daily budget.
        self.assertAlmostEqual(ex.public_config()["budget"]["daily_spent_usd"], 0.0)

    def test_upstream_auth_refusal_is_mapped_safely(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        transport.responses.append(
            (401, error_doc("invalid_api_key", status="401", layer="auth"))
        )
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.execute(quote["quote_id"], True, idempotency_key="demo-key-auth")
        self.assertEqual(ctx.exception.code, "live_auth_failed")
        self.assertEqual(ctx.exception.http_status, 503)
        dumped = json.dumps(
            {
                "code": ctx.exception.code,
                "message": ctx.exception.message,
                "retry_after": ctx.exception.retry_after,
            }
        )
        self.assertNotIn("test-api-key-should-never-leak", dumped)
        self.assertNotIn("test-grant-token-should-never-leak", dumped)

    def test_lost_response_recovers_via_operations_lookup(self):
        transport = FakeTransport([dry_response()])
        ex = self.make_executor(transport)
        quote = ex.quote("")
        transport.calls.clear()

        def handler(method, url, headers, body):
            if method == "POST":
                raise TimeoutError("response lost")
            if "/operations?" in url:
                self.assertEqual(
                    url,
                    "https://api.agentsonintents.com/v1/agents/agent_test_123/operations"
                    "?idempotency_key=demo-key-lost",
                )
                self.assertNotIn("X-Grant-Token", headers)
                return (
                    200,
                    _json_bytes({"data": [{"correlation_id": "op_lost1", "status": "QUEUED"}], "retired": []}),
                )
            if "/v1/status?" in url:
                self.assertNotIn("X-Grant-Token", headers)
                return status_response(correlation_id="op_lost1", status="QUEUED")
            raise AssertionError(f"unexpected {method} {url}")

        transport.handler = handler
        result = ex.execute(
            quote["quote_id"], True, idempotency_key="demo-key-lost", request_id="req-lost"
        )
        self.assertEqual(result["_http_status"], 202)
        self.assertTrue(result["recovered"])
        self.assertEqual(result["status"], "QUEUED")
        self.assertEqual(result["action_status"], "SUBMITTED")
        self.assertEqual(result["correlation_id"], "op_lost1")
        self.assertTrue(result["audit_persisted"])
        self.assertEqual(len(transport.post_calls()), 1)
        row = self.store.get_live_action("demo-key-lost")
        self.assertEqual(row["status"], "SUBMITTED")
        self.assertEqual(row["correlation_id"], "op_lost1")
        self.assertEqual(row["audit_ref"], result["audit_ref"])

    def test_lost_response_without_lookup_result_stays_uncertain_then_resolves(self):
        transport = FakeTransport([dry_response()])
        ex = self.make_executor(transport)
        quote = ex.quote("")
        transport.calls.clear()

        state = {"lookup": "empty"}

        def handler(method, url, headers, body):
            if method == "POST":
                return 503, error_doc("internal_error", status="503", retryable=True)
            if "/operations?" in url:
                if state["lookup"] == "empty":
                    return 200, _json_bytes({"data": [], "retired": []})
                return 200, _json_bytes({"data": [{"correlation_id": "op_later1", "status": "QUEUED"}], "retired": []})
            if "/v1/status?" in url:
                return status_response(correlation_id="op_later1", status="PROCESSING")
            raise AssertionError("unexpected")

        transport.handler = handler
        result = ex.execute(quote["quote_id"], True, idempotency_key="demo-key-uncertain")
        self.assertEqual(result["_http_status"], 202)
        self.assertEqual(result["status"], "UNCERTAIN")
        self.assertEqual(result["action_status"], "UNCERTAIN")
        self.assertFalse(result["recovered"])
        self.assertIsNone(result["correlation_id"])
        self.assertEqual(len(transport.post_calls()), 1)
        row = self.store.get_live_action("demo-key-uncertain")
        self.assertEqual(row["status"], "UNCERTAIN")
        self.assertEqual(row["error_code"], "upstream_http_503")

        # Replay must not resend; it resolves the original operation via lookup.
        state["lookup"] = "found"
        transport.calls.clear()
        replay = ex.execute(quote["quote_id"], True, idempotency_key="demo-key-uncertain")
        self.assertTrue(replay["replayed"])
        self.assertTrue(replay["recovered"])
        self.assertEqual(replay["correlation_id"], "op_later1")
        self.assertEqual(replay["status"], "PROCESSING")
        self.assertEqual(replay["action_status"], "SUBMITTED")
        self.assertEqual(transport.post_calls(), [])


class LiveExecutorStatusTests(LiveExecutorTestBase):
    def test_status_poll_uses_api_key_only_and_sanitizes_response(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        quote = self.get_quote(ex, transport)
        transport.responses.append(live_response())
        executed = ex.execute(quote["quote_id"], True, idempotency_key="demo-key-status")
        self.assertEqual(executed["correlation_id"], "op_abc123")

        transport.calls.clear()
        transport.responses.append(status_response(status="SUCCESS"))
        result = ex.status(correlation_id="op_abc123")
        self.assertEqual(len(transport.calls), 1)
        call = transport.calls[0]
        self.assertEqual(call["method"], "GET")
        self.assertEqual(
            call["url"],
            "https://api.agentsonintents.com/v1/status?correlation_id=op_abc123&wait_ms=2000",
        )
        self.assertEqual(call["headers"]["X-API-Key"], "test-api-key-should-never-leak")
        self.assertNotIn("X-Grant-Token", call["headers"])
        self.assertEqual(result["status"], "SUCCESS")
        self.assertEqual(result["action_status"], "SUCCEEDED")
        self.assertTrue(result["terminal"])
        self.assertEqual(result["correlation_id"], "op_abc123")
        self.assertEqual(result["idempotency_key"], "demo-key-status")
        self.assertEqual(result["audit_ref"], executed["audit_ref"])
        self.assertNotIn("agent_test_123", json.dumps(result))
        self.assertNotIn("payout_address", json.dumps(result))
        self.assertEqual(telemetry.find_sensitive(json.dumps(result)), [])
        row = self.store.get_live_action("demo-key-status")
        self.assertEqual(row["status"], "SUCCEEDED")
        self.assertEqual(row["upstream_status"], "SUCCESS")

    def test_status_by_idempotency_key_recovers_correlation_via_lookup(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        self.store.insert_live_action(
            "demo-key-lookup",
            preset_id=DEFAULT_PRESET_ID,
            body={"origin_asset": "a", "destination_asset": "b", "amount": "1", "confidential": True},
            notional_usd=0.1,
            now=self.now,
        )
        transport.responses.extend(
            [
                (200, _json_bytes({"data": [{"correlation_id": "op_new1", "status": "PROCESSING"}], "retired": []})),
                status_response(correlation_id="op_new1", status="PROCESSING"),
            ]
        )
        result = ex.status(idempotency_key="demo-key-lookup")
        self.assertEqual(result["status"], "PROCESSING")
        self.assertEqual(result["action_status"], "SUBMITTED")
        self.assertEqual(result["correlation_id"], "op_new1")
        self.assertEqual(result["idempotency_key"], "demo-key-lookup")
        self.assertEqual(len(transport.calls), 2)
        self.assertIn(
            "/v1/agents/agent_test_123/operations?idempotency_key=demo-key-lookup",
            transport.calls[0]["url"],
        )
        for call in transport.calls:
            self.assertNotIn("X-Grant-Token", call["headers"])
        row = self.store.get_live_action("demo-key-lookup")
        self.assertEqual(row["correlation_id"], "op_new1")
        self.assertEqual(row["status"], "SUBMITTED")

    def test_status_errors_and_validation(self):
        transport = FakeTransport()
        ex = self.make_executor(transport)
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.status()
        self.assertEqual(ctx.exception.code, "live_status_query_required")
        self.assertEqual(ctx.exception.http_status, 400)
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.status(correlation_id="bad id!")
        self.assertEqual(ctx.exception.code, "live_status_query_invalid")

        transport.responses.append((404, error_doc("not_found", status="404")))
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.status(correlation_id="op_missing1")
        self.assertEqual(ctx.exception.code, "live_operation_not_found")
        self.assertEqual(ctx.exception.http_status, 404)

        # Idempotency key with no local row and no lookup result stays unresolved.
        transport.responses.append((200, _json_bytes({"data": [], "retired": []})))
        with self.assertRaises(LiveExecutionError) as ctx:
            ex.status(idempotency_key="demo-key-unknown")
        self.assertEqual(ctx.exception.code, "live_operation_unresolved")
        self.assertEqual(ctx.exception.http_status, 409)
        self.assertEqual(ctx.exception.retry_after, 2)
        for call in transport.calls:
            self.assertNotIn("X-Grant-Token", call["headers"])


class LiveWebIntegrationTests(LiveExecutorTestBase):
    def setUp(self):
        super().setUp()
        self.transport = FakeTransport()
        self.executor = self.make_executor(self.transport)
        self.app = WebApp(
            adapter=AgentApiAdapter(
                api_key="test-api-key-should-never-leak",
                agent_id="agent_test_123",
                base_url="https://api.agentsonintents.com",
                transport=FakeTransport(),
            ),
            audit_store=self.store,
            live_executor=self.executor,
            auth_token="test-bearer-token",
        )
        self.server = make_server("127.0.0.1", 0, self.app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.app.close()
        super().tearDown()

    def request(self, path, *, method="GET", body=None, auth=True, headers=None):
        req_headers = dict(headers or {})
        if auth:
            req_headers["Authorization"] = "Bearer test-bearer-token"
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        import urllib.error
        import urllib.request

        req = urllib.request.Request(
            self.base + path, data=data, headers=req_headers, method=method
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers), exc.read()

    def test_status_readyz_and_live_flow_over_http(self):
        status, _, body = self.request("/readyz", auth=False)
        self.assertEqual(status, 200)
        ready = json.loads(body)
        self.assertTrue(ready["ready"])
        self.assertEqual(ready["mode"]["mode_label"], "LIVE")
        self.assertTrue(ready["live"]["enabled"])
        self.assertTrue(ready["live"]["ready"])
        self.assertTrue(ready["audit_store"]["persistent"])

        status, _, body = self.request("/api/status", auth=False)
        self.assertEqual(status, 200)
        snapshot = json.loads(body)
        self.assertEqual(snapshot["status"], "operational")
        self.assertTrue(snapshot["live"]["enabled"])
        self.assertEqual(snapshot["live"]["caps"]["per_ip_per_minute"], 6)
        self.assertNotIn("test-api-key-should-never-leak", body.decode("utf-8"))
        self.assertNotIn("test-grant-token-should-never-leak", body.decode("utf-8"))
        self.assertEqual(telemetry.find_sensitive(body.decode("utf-8")), [])

        # Auth is required for live endpoints.
        status, _, body = self.request(
            "/api/live/quote", method="POST", body={}, auth=False
        )
        self.assertEqual(status, 401)

        # Dry quote.
        self.transport.responses.append(dry_response())
        status, _, body = self.request(
            "/api/live/quote", method="POST", body={"preset_id": ""}
        )
        self.assertEqual(status, 200)
        quote = json.loads(body)
        self.assertTrue(quote["executable"])
        quote_id = quote["quote_id"]

        # Confirmation is mandatory.
        status, _, body = self.request(
            "/api/live/execute",
            method="POST",
            body={"quote_id": quote_id, "confirm": False},
        )
        self.assertEqual(status, 400)

        # Live execute.
        self.transport.responses.append(live_response())
        status, _, body = self.request(
            "/api/live/execute",
            method="POST",
            body={
                "quote_id": quote_id,
                "confirm": True,
                "idempotency_key": "demo-key-http1",
            },
        )
        self.assertEqual(status, 202)
        executed = json.loads(body)
        self.assertEqual(executed["status"], "QUEUED")
        self.assertEqual(executed["correlation_id"], "op_abc123")
        self.assertTrue(executed["audit_persisted"])
        self.assertRegex(executed["audit_ref"], r"^aud_[0-9a-f]{24}$")

        # Persisted audit receipt is retrievable with integrity proof.
        status, _, body = self.request(f"/api/audit/{executed['audit_ref']}")
        self.assertEqual(status, 200)
        audit = json.loads(body)
        self.assertEqual(audit["integrity"], "ok")
        self.assertEqual(audit["kind"], "live_swap")
        self.assertEqual(len(audit["bundle_sha256"]), 64)

        # Status poll.
        self.transport.responses.append(status_response(status="SUCCESS"))
        status, _, body = self.request(
            "/api/live/status?correlation_id=op_abc123"
        )
        self.assertEqual(status, 200)
        polled = json.loads(body)
        self.assertEqual(polled["status"], "SUCCESS")
        self.assertTrue(polled["terminal"])

    def test_disabled_app_live_endpoints_return_503(self):
        app = WebApp(adapter=MockNearIntentsAdapter())
        server = make_server("127.0.0.1", 0, app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        import urllib.error
        import urllib.request

        try:
            for path, payload in (
                ("/api/live/quote", {"preset_id": ""}),
                (
                    "/api/live/execute",
                    {"quote_id": "lq_missing", "confirm": True},
                ),
            ):
                req = urllib.request.Request(
                    base + path,
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                try:
                    urllib.request.urlopen(req, timeout=10)
                    self.fail("expected HTTP 503")
                except urllib.error.HTTPError as exc:
                    self.assertEqual(exc.code, 503)
                    body = json.loads(exc.read())
                    self.assertEqual(body["code"], "LIVE_NOT_ENABLED")
            with urllib.request.urlopen(base + "/api/status", timeout=10) as resp:
                snapshot = json.loads(resp.read())
            self.assertFalse(snapshot["live"]["enabled"])
            self.assertEqual(snapshot["mode"]["execution_mode"], "dry_run_only")
            self.assertEqual(
                snapshot["mode"]["label"],
                "DRY-RUN ONLY — no live trades are ever submitted",
            )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
            app.close()


class LiveStartupFailClosedTests(unittest.TestCase):
    def test_live_execution_startup_fails_closed_without_grant(self):
        root = Path(__file__).resolve().parents[1]
        tmp = tempfile.TemporaryDirectory()
        try:
            env = dict(os.environ)
            env.update(
                {
                    "PYTHONDONTWRITEBYTECODE": "1",
                    "MVP_MODE": "live",
                    "MVP_EXECUTION_MODE": "live",
                    "MVP_AUDIT_DB": os.path.join(tmp.name, "audit.db"),
                    "NEAR_INTENTS_AGENT_API_KEY": "test-api-key-should-never-leak",
                    "AGENT_ID": "agent_test_123",
                    "AGENT_GRANT_TOKEN": "",
                    "MVP_WEB_AUTH_TOKEN": "test-bearer-token",
                }
            )
            proc = subprocess.run(
                [sys.executable, "web.py", "--agent-api", "--host", "127.0.0.1"],
                cwd=str(root),
                env=env,
                capture_output=True,
                text=True,
                timeout=20,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("Live execution FAILED CLOSED", proc.stderr)
            self.assertIn("grant_token_missing", proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)
            self.assertNotIn("test-api-key-should-never-leak", proc.stderr)

            # Live execution requires the Agent API adapter mode too.
            env["MVP_MODE"] = "mock"
            env["AGENT_GRANT_TOKEN"] = "test-grant-token-should-never-leak"
            proc = subprocess.run(
                [sys.executable, "web.py", "--mock"],
                cwd=str(root),
                env=env,
                capture_output=True,
                text=True,
                timeout=20,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("Live execution FAILED CLOSED", proc.stderr)
            self.assertIn("MVP_MODE=live", proc.stderr)
            self.assertNotIn("test-grant-token-should-never-leak", proc.stderr)
        finally:
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
