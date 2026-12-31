"""Hardening tests for the optional OpenAI-compatible client + shared HTTP transport."""
from __future__ import annotations

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from src.llm_client import LLMError, OpenAICompatibleClient, get_llm_client
from src.safe_http import (
    ResponseTooLarge,
    UrllibTransport,
    validate_http_url,
)


class FakeTransport:
    def __init__(self, responder):
        self.responder = responder
        self.calls: list[dict] = []

    def request(self, method, url, headers, body, timeout):
        self.calls.append(
            {"method": method, "url": url, "headers": dict(headers), "body": body, "timeout": timeout}
        )
        result = self.responder(self.calls[-1])
        if isinstance(result, BaseException):
            raise result
        return result


def chat_response(content: str):
    return 200, json.dumps(
        {"choices": [{"message": {"content": content}}]}
    ).encode("utf-8")


class URLValidationTests(unittest.TestCase):
    def test_https_and_loopback_http_only(self):
        self.assertEqual(
            validate_http_url("https://api.openai.com/v1/", allow_path=True), "https://api.openai.com/v1"
        )
        self.assertEqual(validate_http_url("http://127.0.0.1:11434/v1", allow_path=True), "http://127.0.0.1:11434/v1")
        self.assertEqual(validate_http_url("http://localhost:8000/v1", allow_path=True), "http://localhost:8000/v1")
        for bad in (
            "",
            "   ",
            "http://api.openai.com/v1",
            "ftp://api.openai.com/v1",
            "https://user:pass@api.openai.com/v1",
            "https://api.openai.com/v1?x=1",
            "https://api.openai.com/v1#frag",
            "https://api.openai.com/v 1",
            "https://api.openai.com:notaport/v1",
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_http_url(bad, allow_path=True)

    def test_agent_api_origin_rejects_paths(self):
        with self.assertRaises(ValueError):
            validate_http_url("https://api.agentsonintents.com/v1", allow_path=False)


class OpenAICompatibleClientTests(unittest.TestCase):
    def test_happy_path_and_headers(self):
        transport = FakeTransport(lambda call: chat_response('{"ok": true}'))
        client = OpenAICompatibleClient(
            api_key="sk-test-1234567890abcdef",
            base_url="https://api.openai.com/v1/",
            model="test-model",
            transport=transport,
            timeout=12.0,
        )
        self.assertEqual(client.complete("system", "user"), '{"ok": true}')
        call = transport.calls[0]
        self.assertEqual(call["method"], "POST")
        self.assertEqual(call["url"], "https://api.openai.com/v1/chat/completions")
        self.assertEqual(call["timeout"], 12.0)
        self.assertEqual(call["headers"]["Authorization"], "Bearer sk-test-1234567890abcdef")
        body = json.loads(call["body"].decode("utf-8"))
        self.assertEqual(body["model"], "test-model")
        self.assertEqual([m["role"] for m in body["messages"]], ["system", "user"])

    def test_invalid_configuration_fails_closed(self):
        cases = [
            {"api_key": "", "base_url": "https://api.openai.com/v1", "model": "m"},
            {"api_key": "key", "base_url": "https://api.openai.com/v1", "model": ""},
            {"api_key": "key", "base_url": "http://api.openai.com/v1", "model": "m"},
            {"api_key": "key", "base_url": "https://user:pass@api.openai.com/v1", "model": "m"},
            {"api_key": "key", "base_url": "https://api.openai.com/v1?debug=1", "model": "m"},
        ]
        for kwargs in cases:
            with self.subTest(kwargs=kwargs), self.assertRaises(LLMError):
                OpenAICompatibleClient(**kwargs)

    def test_errors_never_include_api_key_or_body(self):
        secret = "sk-test-secret-1234567890abcdef"
        cases = [
            lambda call: (500, b'{"error": "echo sk-test-secret-1234567890abcdef"}'),
            lambda call: (401, b'{"error": "bad key"}'),
            lambda call: (200, b"not json"),
            lambda call: (200, b""),
            lambda call: (200, json.dumps({"choices": []}).encode()),
            lambda call: (200, json.dumps({"choices": [{"message": {"content": 5}}]}).encode()),
            lambda call: TimeoutError("timed out"),
            lambda call: OSError("connection reset"),
        ]
        for responder in cases:
            client = OpenAICompatibleClient(
                api_key=secret,
                base_url="https://api.openai.com/v1",
                model="m",
                transport=FakeTransport(responder),
            )
            with self.assertRaises(LLMError) as ctx:
                client.complete("system", "user")
            self.assertNotIn(secret, str(ctx.exception))

    def test_get_llm_client_defaults_to_mock_without_key(self):
        import os
        from unittest import mock

        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("LLM_API_KEY", None)
            os.environ.pop("OPENAI_API_KEY", None)
            self.assertFalse(get_llm_client().is_live)


    def test_max_tokens_is_forwarded_when_configured(self):
        transport = FakeTransport(lambda call: chat_response('{"ok": true}'))
        client = OpenAICompatibleClient(
            api_key="sk-test-key-1234567890abcdef",
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            transport=transport,
            max_tokens=256,
        )
        client.complete("system", "user")
        body = json.loads(transport.calls[0]["body"].decode("utf-8"))
        self.assertEqual(body["max_tokens"], 256)
        with self.assertRaises(LLMError):
            OpenAICompatibleClient(
                api_key="k", base_url="https://api.openai.com/v1", model="m", max_tokens=0
            )
        with self.assertRaises(LLMError):
            OpenAICompatibleClient(
                api_key="k", base_url="https://api.openai.com/v1", model="m", max_tokens=True
            )


class QuotaLLMClientTests(unittest.TestCase):
    class _Inner:
        is_live = True

        def __init__(self):
            self.calls = 0

        def complete(self, system, user):
            self.calls += 1
            return '{"amount": "1"}'

    def _client(self, inner, *, minute=2, day=3, now=1_800_000_000.0):
        from src.llm_client import QuotaLLMClient

        clock = {"now": now}
        client = QuotaLLMClient(
            inner,
            max_calls_per_minute=minute,
            max_calls_per_day=day,
            clock=lambda: clock["now"],
        )
        return client, clock

    def test_per_minute_quota_blocks_then_recovers(self):
        inner = self._Inner()
        client, clock = self._client(inner, minute=2, day=10)
        self.assertTrue(client.is_live)
        client.complete("s", "u")
        client.complete("s", "u")
        with self.assertRaises(LLMError) as ctx:
            client.complete("s", "u")
        self.assertIn("per-minute", str(ctx.exception))
        self.assertEqual(inner.calls, 2)
        stats = client.stats()
        self.assertEqual(stats["calls_this_minute"], 2)
        self.assertEqual(stats["rejected_minute"], 1)
        self.assertEqual(stats["calls_total"], 2)
        # Sliding window recovers after 60s.
        clock["now"] += 61.0
        client.complete("s", "u")
        self.assertEqual(inner.calls, 3)

    def test_daily_quota_blocks_and_resets_at_utc_midnight(self):
        inner = self._Inner()
        client, clock = self._client(inner, minute=10, day=3, now=1_800_000_000.0)
        for _ in range(3):
            client.complete("s", "u")
        with self.assertRaises(LLMError) as ctx:
            client.complete("s", "u")
        self.assertIn("daily", str(ctx.exception))
        self.assertEqual(client.stats()["calls_today"], 3)
        # Next UTC day resets the daily counter.
        clock["now"] += 86_400.0
        client.complete("s", "u")
        self.assertEqual(inner.calls, 4)
        self.assertEqual(client.stats()["rejected_day"], 1)

    def test_invalid_quota_or_mock_inner_fails_closed(self):
        from src.llm_client import MockLLMClient, QuotaLLMClient

        for kwargs in (
            {"max_calls_per_minute": 0, "max_calls_per_day": 1},
            {"max_calls_per_minute": 1, "max_calls_per_day": 0},
            {"max_calls_per_minute": True, "max_calls_per_day": 1},
        ):
            with self.subTest(kwargs=kwargs), self.assertRaises(LLMError):
                QuotaLLMClient(MockLLMClient(), **kwargs)
        mock_inner = type("X", (), {"is_live": False, "complete": lambda self, s, u: ""})()
        with self.assertRaises(LLMError):
            QuotaLLMClient(mock_inner, max_calls_per_minute=1, max_calls_per_day=1)

    def test_get_llm_client_wraps_live_key_in_quota_client(self):
        import os
        from unittest import mock

        from src.llm_client import QuotaLLMClient

        env = {
            "LLM_API_KEY": "sk-test-key-1234567890abcdef",
            "OPENAI_BASE_URL": "https://api.openai.com/v1",
            "LLM_MODEL": "gpt-4o-mini",
            "LLM_MAX_TOKENS": "128",
            "LLM_MAX_CALLS_PER_MINUTE": "7",
            "LLM_MAX_CALLS_PER_DAY": "70",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            client = get_llm_client()
            self.assertIsInstance(client, QuotaLLMClient)
            self.assertTrue(client.is_live)
            self.assertEqual(client.max_calls_per_minute, 7)
            self.assertEqual(client.max_calls_per_day, 70)
            self.assertEqual(client.inner.max_tokens, 128)
        with mock.patch.dict(os.environ, {**env, "LLM_MAX_CALLS_PER_DAY": "nope"}, clear=False):
            with self.assertRaises(LLMError):
                get_llm_client()


class _HttpFixture:
    """Tiny local HTTP server for redirect / size-cap transport tests."""

    def __init__(self):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):  # noqa: A002
                return

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                outer.seen_paths.append((self.path, dict(self.headers)))
                if self.path.startswith("/redirect"):
                    self.send_response(302)
                    self.send_header("Location", "/target")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if self.path == "/target":
                    body = b'{"choices":[{"message":{"content":"leaked"}}]}'
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.startswith("/huge"):
                    body = b"{" + b"x" * (3 * 1024 * 1024) + b"}"
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    try:
                        self.wfile.write(body)
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    return
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

        self.seen_paths: list[tuple[str, dict]] = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.port}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


class TransportHardeningTests(unittest.TestCase):
    def setUp(self):
        self.fixture = _HttpFixture()

    def tearDown(self):
        self.fixture.close()

    def test_redirects_are_not_followed_and_auth_is_not_forwarded(self):
        transport = UrllibTransport()
        status, _raw = transport.request(
            "POST",
            self.fixture.base + "/redirect",
            {"Authorization": "Bearer sk-test-secret-1234567890abcdef"},
            b"{}",
            5.0,
        )
        self.assertEqual(status, 302)
        self.assertEqual([path for path, _ in self.fixture.seen_paths], ["/redirect"])

        client = OpenAICompatibleClient(
            api_key="sk-test-secret-1234567890abcdef",
            base_url=self.fixture.base + "/redirect",
            model="m",
        )
        with self.assertRaises(LLMError) as ctx:
            client.complete("s", "u")
        self.assertIn("HTTP 302", str(ctx.exception))
        self.assertEqual([path for path, _ in self.fixture.seen_paths], ["/redirect", "/redirect/chat/completions"])
        self.assertNotIn("sk-test-secret", str(ctx.exception))

    def test_response_size_cap(self):
        transport = UrllibTransport(max_response_bytes=1024)
        with self.assertRaises(ResponseTooLarge):
            transport.request("POST", self.fixture.base + "/huge", {}, b"{}", 5.0)

        client = OpenAICompatibleClient(
            api_key="sk-test-1234567890abcdef",
            base_url=self.fixture.base + "/huge",
            model="m",
            max_response_bytes=1024,
        )
        with self.assertRaises(LLMError) as ctx:
            client.complete("s", "u")
        self.assertIn("size limit", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
