"""Tests for the minimal zero-dependency web UI (web.py)."""
from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from src import config, telemetry
from src.agent_api_adapter import AgentApiAdapter
from src.near_intents_adapter import MockNearIntentsAdapter
from web import (
    WebApp,
    WebBusyError,
    WebTimeoutError,
    build_web_adapter,
    is_loopback_host,
    make_server,
    resolve_web_mode,
    validate_bind_security,
)


class BlockingAdapter(MockNearIntentsAdapter):
    """Test adapter that blocks inside get_quotes until released."""

    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
        self.finished = threading.Event()

    def get_quotes(self, intent):
        self.started.set()
        self.release.wait(timeout=5)
        try:
            return super().get_quotes(intent)
        finally:
            self.finished.set()


def start_test_server(app):
    server = make_server("127.0.0.1", 0, app)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, f"http://127.0.0.1:{server.server_address[1]}"


def stop_test_server(server, thread, app):
    server.shutdown()
    server.server_close()
    thread.join(timeout=2)
    app.close()


def http_request(base, path, *, data=None, content_type="application/json", method=None, headers=None):
    request_headers = dict(headers or {})
    body = None
    if data is not None:
        if isinstance(data, (dict, list)):
            body = json.dumps(data).encode("utf-8")
        elif isinstance(data, str):
            body = data.encode("utf-8")
        else:
            body = data
        if content_type:
            request_headers["Content-Type"] = content_type
    req = urllib.request.Request(base + path, data=body, headers=request_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


class WebAppTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")
        self.app = WebApp(adapter=MockNearIntentsAdapter())

    def tearDown(self):
        self.app.close()
        config.set_profile("balanced_defi")

    def test_mode_and_config_expose_labels_and_profiles(self):
        mode = self.app.mode_info()
        self.assertEqual(mode["llm"], "mock")
        self.assertEqual(mode["adapter"], "mock")
        self.assertEqual(mode["execution"], "dry_run_only")
        self.assertFalse(mode["live_execution"])
        cfg = self.app.config_payload()
        self.assertEqual(cfg["default_profile"], "balanced_defi")
        names = {item["name"] for item in cfg["profiles"]}
        self.assertEqual(names, set(config.available_profiles()))

    def test_normal_run_is_labeled_and_redacted(self):
        payload = self.app.run(
            "Swap 100 USDC to BNB. notes: reach me at alice@example.com",
            warn_action="sanitize",
        )
        self.assertEqual(payload["mode"]["execution"], "dry_run_only")
        self.assertEqual(payload["mode"]["execution_mode"], "dry_run_only")
        self.assertEqual(payload["mode"]["adapter_mode"], "mock")
        self.assertEqual(payload["mode"]["mode_label"], "MOCK")
        self.assertFalse(payload["mode"]["live_read_only"])
        self.assertFalse(payload["mode"]["live_execution"])
        self.assertEqual(payload["final_status"], "submitted")
        text = json.dumps(payload)
        self.assertNotIn("alice@example.com", text)
        self.assertEqual(telemetry.find_sensitive(text), [])

    def test_warn_pauses_then_sanitize_original_and_cancel_work(self):
        request = "Swap 123.4567 USDC to BNB privately"
        paused = self.app.run(request)
        self.assertEqual(paused["final_status"], "awaiting_confirmation")
        self.assertTrue(paused["pending_warn"])
        review = paused["warn_review"]
        self.assertEqual(review["sanitized_intent"]["amount"], "123.46")
        self.assertTrue(any(row["changed"] for row in review["diff"]))

        sanitized = self.app.run(request, warn_action="sanitize")
        self.assertEqual(sanitized["final_status"], "submitted")
        self.assertFalse(sanitized["pending_warn"])
        self.assertIn("sanitized", json.dumps(sanitized["steps"]))
        self.assertIn("123.46", json.dumps(sanitized["steps"]))

        original = self.app.run(request, warn_action="original")
        self.assertEqual(original["final_status"], "submitted")
        # Original precise amount is redacted on the way to the browser.
        self.assertEqual(telemetry.find_sensitive(json.dumps(original)), [])

        cancelled = self.app.run(request, warn_action="cancel")
        self.assertEqual(cancelled["final_status"], "awaiting_confirmation")
        self.assertFalse(any(step["step"] == "validator" for step in cancelled["steps"]))

    def test_policy_selection_is_applied_and_restored(self):
        result = self.app.run(
            "Swap 100 USDC to BNB privately", policy="strict_paranoid"
        )
        self.assertEqual(result["profile"], "strict_paranoid")
        # The strict 5/5 privacy floor rejects the mock quotes; the key point is
        # the selected profile was applied for this run and restored afterwards.
        self.assertEqual(result["final_status"], "rejected_all_quotes")
        self.assertEqual(config.active_profile(), "balanced_defi")

    def test_demo_fast_still_blocks_pii_even_with_warn_action(self):
        result = self.app.run(
            "Swap 100 USDC to BNB. notes: reach me at alice@example.com",
            policy="demo_fast",
            warn_action="sanitize",
        )
        self.assertEqual(result["final_status"], "blocked_by_firewall")
        self.assertNotIn("alice@example.com", json.dumps(result))

    def test_invalid_requests_raise_value_error(self):
        cases = [
            lambda: self.app.run(""),
            lambda: self.app.run("   "),
            lambda: self.app.run([]),
            lambda: self.app.run({}),
            lambda: self.app.run("Swap 100 USDC to BNB", policy="unknown"),
            lambda: self.app.run("Swap 100 USDC to BNB", policy=123),
            lambda: self.app.run("Swap 100 USDC to BNB", warn_action="delete"),
            lambda: self.app.run("Swap 100 USDC to BNB", warn_action=123),
        ]
        for call in cases:
            with self.subTest(call=call), self.assertRaises(ValueError):
                call()

    def test_json_text_input_is_accepted(self):
        payload = self.app.run(
            {
                "from_token": "USDC",
                "to_token": "BNB",
                "amount": "100",
            }
        )
        self.assertEqual(payload["final_status"], "submitted")


class WebHardeningTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")

    def tearDown(self):
        config.set_profile("balanced_defi")

    def test_concurrent_requests_use_isolated_policy_contexts(self):
        app = WebApp(adapter=MockNearIntentsAdapter(), max_workers=8)
        try:
            def call(index):
                policy = "strict_paranoid" if index % 2 else "balanced_defi"
                return index, policy, app.run(
                    "Swap 100 USDC to BNB privately",
                    policy=policy,
                    request_id=f"req-{index:04d}",
                )

            with ThreadPoolExecutor(max_workers=8) as pool:
                results = list(pool.map(call, range(24)))

            for index, policy, payload in results:
                self.assertEqual(payload["request_id"], f"req-{index:04d}")
                self.assertEqual(payload["profile"], policy)
                if policy == "strict_paranoid":
                    self.assertEqual(payload["final_status"], "rejected_all_quotes")
                else:
                    self.assertEqual(payload["final_status"], "submitted")
            # No request mutated the process default profile.
            self.assertEqual(config.active_profile(), "balanced_defi")
        finally:
            app.close()

    def test_structured_json_logs_carry_request_id_and_stage_timings(self):
        app = WebApp(adapter=MockNearIntentsAdapter())
        buffer = io.StringIO()
        try:
            with contextlib.redirect_stderr(buffer):
                payload = app.run(
                    "Swap 100 USDC to BNB privately",
                    policy="balanced_defi",
                    request_id="request-fixed-001",
                )
        finally:
            app.close()
        self.assertEqual(payload["request_id"], "request-fixed-001")
        self.assertIn("timings_ms", payload)
        self.assertIn("planner", payload["timings_ms"])

        lines = [line for line in buffer.getvalue().splitlines() if line.strip()]
        records = [json.loads(line) for line in lines]
        self.assertTrue(all(record["event"] for record in records))
        self.assertTrue(all(record["request_id"] == "request-fixed-001" for record in records))
        events = {record["event"] for record in records}
        self.assertIn("stage_complete", events)
        self.assertIn("pipeline_complete", events)
        self.assertIn("request_complete", events)
        stages = {record["stage"] for record in records if record["event"] == "stage_complete"}
        self.assertEqual(stages, {"planner", "firewall", "validator"})
        self.assertTrue(
            all(isinstance(record["duration_ms"], (int, float)) for record in records if record["event"] == "stage_complete")
        )
        final = next(record for record in records if record["event"] == "pipeline_complete")
        for key in ("planner", "firewall", "validator", "total"):
            self.assertIn(key, final["timings_ms"])
        # Raw user text is never written to logs.
        self.assertNotIn("Swap 100 USDC", buffer.getvalue())

    def test_bounded_pool_rejects_when_busy_and_releases_slot(self):
        adapter = BlockingAdapter()
        app = WebApp(adapter=adapter, max_workers=1, request_deadline_sec=5.0)
        outcome = {}
        try:
            worker = threading.Thread(
                target=lambda: outcome.setdefault(
                    "payload", app.run_bounded("Swap 100 USDC to BNB privately")
                )
            )
            worker.start()
            self.assertTrue(adapter.started.wait(timeout=2))
            with self.assertRaises(WebBusyError):
                app.run_bounded("Swap 100 USDC to BNB privately")
            adapter.release.set()
            worker.join(timeout=3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(outcome["payload"]["final_status"], "submitted")
            # Slot is free again after the worker finishes.
            again = app.run_bounded("Swap 100 USDC to BNB privately")
            self.assertEqual(again["final_status"], "submitted")
        finally:
            adapter.release.set()
            app.close()

    def test_request_deadline_fails_with_timeout_and_keeps_bound(self):
        adapter = BlockingAdapter()
        app = WebApp(adapter=adapter, max_workers=1, request_deadline_sec=0.08)
        try:
            started = time.monotonic()
            with self.assertRaises(WebTimeoutError):
                app.run_bounded("Swap 100 USDC to BNB privately")
            elapsed = time.monotonic() - started
            self.assertLess(elapsed, 1.5)
            # The timed-out worker still occupies its slot until it finishes.
            with self.assertRaises(WebBusyError):
                app.run_bounded("Swap 100 USDC to BNB privately")
            adapter.release.set()
            self.assertTrue(adapter.finished.wait(timeout=2))
            deadline = time.monotonic() + 2
            while True:
                try:
                    payload = app.run_bounded("Swap 100 USDC to BNB privately")
                    break
                except WebBusyError:
                    if time.monotonic() > deadline:
                        raise
                    time.sleep(0.01)
            self.assertEqual(payload["final_status"], "submitted")
        finally:
            adapter.release.set()
            app.close()

    def test_readiness_reports_adapter_config_without_network(self):
        default_app = WebApp(adapter=MockNearIntentsAdapter())
        try:
            ready = default_app.readiness()
            self.assertTrue(ready["ready"])
            self.assertEqual(ready["adapter"]["mode"], "mock")
            self.assertEqual(ready["adapter"]["reasons"], [])
            # auth_required is advertised in config (false by default on loopback).
            self.assertFalse(default_app.config_payload()["limits"]["auth_required"])
        finally:
            default_app.close()

        adapter = AgentApiAdapter(
            api_key="", base_url="https://api.agentsonintents.com", agent_id=""
        )
        configured_app = WebApp(adapter=adapter)
        try:
            not_ready = configured_app.readiness()
            self.assertFalse(not_ready["ready"])
            self.assertEqual(not_ready["adapter"]["mode"], "agent_api_dry_run")
            self.assertIn("api_key_missing", not_ready["adapter"]["reasons"])
            self.assertIn("agent_id_missing", not_ready["adapter"]["reasons"])
        finally:
            configured_app.close()

    def test_bind_security_requires_token_off_loopback(self):
        self.assertTrue(is_loopback_host("127.0.0.1"))
        self.assertTrue(is_loopback_host("localhost"))
        self.assertFalse(is_loopback_host("0.0.0.0"))
        self.assertEqual(validate_bind_security("127.0.0.1", ""), "")
        self.assertEqual(validate_bind_security("0.0.0.0", "  token  "), "token")
        with self.assertRaises(ValueError):
            validate_bind_security("0.0.0.0", "")
        with self.assertRaises(ValueError):
            validate_bind_security("0.0.0.0", "   ")


class WebSecurityAndFailureHttpTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")

    def tearDown(self):
        config.set_profile("balanced_defi")

    def test_readiness_split_and_healthz_liveness(self):
        app = WebApp(
            adapter=AgentApiAdapter(
                api_key="", base_url="https://api.agentsonintents.com", agent_id=""
            )
        )
        server, thread, base = start_test_server(app)
        try:
            status, _, body = http_request(base, "/healthz")
            self.assertEqual((status, json.loads(body)), (200, {"ok": True}))
            status, _, body = http_request(base, "/livez")
            self.assertEqual((status, json.loads(body)), (200, {"ok": True}))
            status, _, body = http_request(base, "/readyz")
            self.assertEqual(status, 503)
            payload = json.loads(body)
            self.assertFalse(payload["ready"])
            self.assertIn("api_key_missing", payload["adapter"]["reasons"])
        finally:
            stop_test_server(server, thread, app)

        mock_app = WebApp(adapter=MockNearIntentsAdapter())
        server, thread, base = start_test_server(mock_app)
        try:
            status, _, body = http_request(base, "/readyz")
            self.assertEqual((status, json.loads(body)["ready"]), (200, True))
        finally:
            stop_test_server(server, thread, mock_app)

    def test_resolve_web_mode_precedence_and_fail_closed(self):
        self.assertEqual(resolve_web_mode(env={}), "mock")
        self.assertEqual(resolve_web_mode(agent_api=True, env={}), "live")
        self.assertEqual(resolve_web_mode(env={"MVP_MODE": "live"}), "live")
        self.assertEqual(resolve_web_mode(env={"MVP_MODE": " LIVE "}), "live")
        self.assertEqual(resolve_web_mode(env={"MVP_MODE": "mock"}), "mock")
        # Explicit --mock overrides MVP_MODE=live for deterministic CI runs.
        self.assertEqual(resolve_web_mode(mock=True, env={"MVP_MODE": "live"}), "mock")
        with self.assertRaises(ValueError):
            resolve_web_mode(mock=True, agent_api=True, env={})
        with self.assertRaises(ValueError):
            resolve_web_mode(env={"MVP_MODE": "production"})
        self.assertEqual(getattr(build_web_adapter("mock"), "mode", ""), "mock")
        self.assertEqual(
            getattr(build_web_adapter("live"), "mode", ""), "agent_api_dry_run"
        )

    def test_live_read_only_mode_info_and_config_are_honest_and_secret_free(self):
        adapter = AgentApiAdapter(
            api_key="test-secret-key-should-never-leak",
            base_url="https://api.agentsonintents.com",
            agent_id="agent-test-123",
        )
        app = WebApp(adapter=adapter)
        try:
            mode = app.mode_info()
            self.assertEqual(mode["adapter"], "agent_api_dry_run")
            self.assertEqual(mode["adapter_mode"], "agent_api_dry_run")
            self.assertEqual(mode["execution"], "dry_run_only")
            self.assertEqual(mode["execution_mode"], "dry_run_only")
            self.assertEqual(mode["mode_label"], "LIVE READ-ONLY")
            self.assertTrue(mode["live_read_only"])
            self.assertFalse(mode["live_execution"])

            cfg = app.config_payload()
            self.assertEqual(cfg["mode"]["adapter_mode"], "agent_api_dry_run")
            self.assertEqual(cfg["mode"]["execution_mode"], "dry_run_only")
            self.assertEqual(cfg["mode"]["mode_label"], "LIVE READ-ONLY")
            self.assertEqual(cfg["verification"]["adapter_mode"], "agent_api_dry_run")
            self.assertEqual(cfg["verification"]["dry_quotes"], "dry_run_read_only")
            self.assertFalse(cfg["verification"]["live_execution"])
            dumped = json.dumps(cfg)
            self.assertNotIn("test-secret-key-should-never-leak", dumped)
            self.assertNotIn("agent-test-123", dumped)
        finally:
            app.close()

    def test_live_mode_startup_fails_closed_without_credentials(self):
        root = Path(__file__).resolve().parents[1]
        env = dict(os.environ)
        env["NEAR_INTENTS_AGENT_API_KEY"] = ""
        env["AGENT_ID"] = ""
        env["MVP_MODE"] = "live"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        proc = subprocess.run(
            [sys.executable, "web.py", "--agent-api"],
            cwd=str(root),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("FAILED CLOSED", proc.stderr)
        self.assertIn("api_key_missing", proc.stderr)
        self.assertIn("agent_id_missing", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

        conflict = subprocess.run(
            [sys.executable, "web.py", "--mock", "--agent-api"],
            cwd=str(root),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(conflict.returncode, 2)
        self.assertIn("mutually exclusive", conflict.stderr)

    def test_optional_bearer_auth_and_rate_limit(self):
        app = WebApp(
            adapter=MockNearIntentsAdapter(),
            auth_token="test-bearer-token-1234567890",
            rate_limit_per_minute=2,
        )
        server, thread, base = start_test_server(app)
        try:
            # Probes stay unauthenticated.
            self.assertEqual(http_request(base, "/healthz")[0], 200)
            self.assertEqual(http_request(base, "/readyz")[0], 200)

            status, headers, _ = http_request(base, "/api/config")
            self.assertEqual(status, 401)
            self.assertIn("Bearer", headers.get("WWW-Authenticate", ""))

            status, _, _ = http_request(
                base, "/api/config", headers={"Authorization": "Bearer wrong-token"}
            )
            self.assertEqual(status, 401)

            status, _, body = http_request(
                base,
                "/api/config",
                headers={"Authorization": "Bearer test-bearer-token-1234567890"},
            )
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)["limits"]["auth_required"])

            status, _, _ = http_request(
                base,
                "/api/run",
                data={"input": "Swap 100 USDC to BNB privately"},
            )
            self.assertEqual(status, 401)

            status, headers, body = http_request(
                base,
                "/api/run",
                data={"input": "Swap 100 USDC to BNB privately"},
                headers={"X-API-Token": "test-bearer-token-1234567890"},
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["final_status"], "submitted")
            self.assertTrue(headers.get("X-Request-Id"))

            # Rate limit: one POST per minute allowed; next is 429 with Retry-After.
            status, headers, _ = http_request(
                base,
                "/api/run",
                data={"input": "Swap 100 USDC to BNB privately"},
                headers={"Authorization": "Bearer test-bearer-token-1234567890"},
            )
            self.assertEqual(status, 429)
            self.assertIn("Retry-After", headers)
        finally:
            stop_test_server(server, thread, app)

    def test_busy_and_timeout_http_statuses(self):
        adapter = BlockingAdapter()
        app = WebApp(adapter=adapter, max_workers=1, request_deadline_sec=0.1)
        server, thread, base = start_test_server(app)
        try:
            status, _, body = http_request(
                base, "/api/run", data={"input": "Swap 100 USDC to BNB privately"}
            )
            self.assertEqual(status, 504)
            self.assertIn("deadline", json.loads(body)["error"])
            adapter.release.set()
            self.assertTrue(adapter.finished.wait(timeout=2))
            # Let the timed-out worker finish its tail (audit write, slot release).
            self.assertTrue(app.wait_idle(timeout=2))

            # Now block a request and hit the server concurrently -> 503.
            app.request_deadline_sec = 5.0
            adapter.started.clear()
            adapter.release.clear()
            adapter.finished.clear()
            first = {}

            def run_first():
                first["response"] = http_request(
                    base, "/api/run", data={"input": "Swap 100 USDC to BNB privately"}
                )

            worker = threading.Thread(target=run_first)
            worker.start()
            self.assertTrue(adapter.started.wait(timeout=2))
            status, headers, body = http_request(
                base, "/api/run", data={"input": "Swap 100 USDC to BNB privately"}
            )
            self.assertEqual(status, 503)
            self.assertIn("Retry-After", headers)
            self.assertIn("busy", json.loads(body)["error"])
            adapter.release.set()
            worker.join(timeout=3)
            self.assertEqual(first["response"][0], 200)
        finally:
            adapter.release.set()
            stop_test_server(server, thread, app)


class WebHttpTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")
        self.app = WebApp(adapter=MockNearIntentsAdapter())
        self.server = make_server("127.0.0.1", 0, self.app)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.app.close()
        config.set_profile("balanced_defi")

    def request(self, path, *, data=None, content_type="application/json", method=None):
        headers = {}
        body = None
        if data is not None:
            if isinstance(data, (dict, list)):
                body = json.dumps(data).encode("utf-8")
            elif isinstance(data, str):
                body = data.encode("utf-8")
            else:
                body = data
            if content_type:
                headers["Content-Type"] = content_type
        req = urllib.request.Request(
            self.base + path, data=body, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers), exc.read()

    def test_get_routes_and_headers(self):
        status, headers, body = self.request("/")
        self.assertEqual(status, 200)
        html = body.decode("utf-8")
        self.assertIn("Trivium", html)
        self.assertIn("textContent", html)
        self.assertNotIn("innerHTML", html)
        self.assertIn("nosniff", headers.get("X-Content-Type-Options", ""))
        self.assertIn("default-src 'none'", headers.get("Content-Security-Policy", ""))

        status, _, body = self.request("/api/config")
        self.assertEqual(status, 200)
        cfg = json.loads(body)
        self.assertEqual(cfg["mode"]["execution"], "dry_run_only")

        status, _, body = self.request("/healthz")
        self.assertEqual((status, json.loads(body)), (200, {"ok": True}))

        status, _, _ = self.request("/does-not-exist")
        self.assertEqual(status, 404)

    def test_run_endpoint_success_and_error_paths(self):
        status, _, body = self.request(
            "/api/run",
            data={"input": "Swap 100 USDC to BNB privately", "policy": "balanced_defi"},
        )
        self.assertEqual(status, 200)
        payload = json.loads(body)
        self.assertEqual(payload["final_status"], "submitted")
        self.assertEqual(payload["mode"]["execution"], "dry_run_only")

        # WARN paused over HTTP.
        status, _, body = self.request(
            "/api/run", data={"input": "Swap 123.4567 USDC to BNB privately"}
        )
        payload = json.loads(body)
        self.assertEqual((status, payload["final_status"]), (200, "awaiting_confirmation"))
        self.assertTrue(payload["pending_warn"])

        status, _, body = self.request(
            "/api/run",
            data={"input": "Swap 123.4567 USDC to BNB privately", "warn_action": "sanitize"},
        )
        self.assertEqual((status, json.loads(body)["final_status"]), (200, "submitted"))

        status, _, _ = self.request("/api/run", data={"input": "x"}, content_type="text/plain")
        self.assertEqual(status, 415)
        status, _, _ = self.request("/api/run", data="{not json")
        self.assertEqual(status, 400)
        status, _, _ = self.request("/api/run", data=[])
        self.assertEqual(status, 400)
        status, _, _ = self.request("/api/run", data={"input": ""})
        self.assertEqual(status, 400)
        status, _, _ = self.request("/api/run", data={"input": "Swap 100 USDC to BNB", "policy": "bogus"})
        self.assertEqual(status, 400)
        status, _, _ = self.request("/api/run", data={"input": "x", "warn_action": "bogus"})
        self.assertEqual(status, 400)

    def test_oversized_body_rejected(self):
        huge = "x" * (70 * 1024)
        status, _, _ = self.request("/api/run", data={"input": huge})
        self.assertEqual(status, 413)

    def test_unknown_post_path_is_404(self):
        status, _, _ = self.request("/other", data={"input": "x"})
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
