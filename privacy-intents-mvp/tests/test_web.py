"""Tests for the minimal zero-dependency web UI (web.py)."""
from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request

from src import config, telemetry
from src.near_intents_adapter import MockNearIntentsAdapter
from web import WebApp, make_server


class WebAppTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")
        self.app = WebApp(adapter=MockNearIntentsAdapter())

    def tearDown(self):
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
        self.assertIn("Confidential Intents", html)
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
