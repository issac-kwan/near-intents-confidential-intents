"""Clean wrapper around an OpenAI-compatible chat API, with a deterministic mock.

Mock mode is the default: with no `LLM_API_KEY` configured, `MockLLMClient`
returns an empty completion and every agent uses its deterministic rule-based
path — which is the mock implementation of the LLM's job. With a key set, the
same agents transparently use the live client (agents always re-validate LLM
output strictly and fail closed when it is malformed).

The live client uses the same hardened stdlib transport as the Agent API
adapter: validated HTTPS base URL (HTTP only for loopback), redirects refused
so the Bearer token is never forwarded, and capped response size.
"""
from __future__ import annotations

import json
import os
from typing import Protocol

from src.safe_http import (
    MAX_RESPONSE_BYTES,
    ResponseTooLarge,
    UrllibTransport,
    validate_http_url,
)


class LLMError(RuntimeError):
    """Fail-closed error raised by the live LLM client (never includes secrets)."""


class LLMClient(Protocol):
    is_live: bool

    def complete(self, system: str, user: str) -> str: ...


class MockLLMClient:
    """Deterministic no-op LLM: no network, no keys, reproducible output."""

    is_live = False

    def complete(self, system: str, user: str) -> str:
        return ""


class OpenAICompatibleClient:
    """Minimal OpenAI-compatible chat client using only the standard library."""

    is_live = True

    def __init__(
        self,
        api_key: str,
        base_url: str,
        model: str,
        timeout: float = 30.0,
        *,
        transport=None,
        max_response_bytes: int = MAX_RESPONSE_BYTES,
        max_tokens: int | None = None,
    ):
        if not isinstance(api_key, str) or not api_key.strip():
            raise LLMError("LLM_API_KEY is empty")
        if not isinstance(model, str) or not model.strip():
            raise LLMError("LLM_MODEL is empty")
        if max_tokens is not None and (
            isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or max_tokens <= 0
        ):
            raise LLMError("max_tokens must be a positive integer")
        try:
            self.base_url = validate_http_url(
                base_url, allow_path=True, label="OPENAI_BASE_URL"
            )
        except ValueError as exc:
            raise LLMError(str(exc)) from exc
        self.api_key = api_key.strip()
        self.model = model.strip()
        self.timeout = float(timeout)
        self.transport = transport or UrllibTransport()
        self.max_response_bytes = int(max_response_bytes)
        self.max_tokens = max_tokens

    def complete(self, system: str, user: str) -> str:
        request_body: dict = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": 0,
        }
        if self.max_tokens is not None:
            request_body["max_tokens"] = self.max_tokens
        payload = json.dumps(request_body).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {self.api_key}",
        }
        url = f"{self.base_url}/chat/completions"
        try:
            status, raw = self.transport.request(
                "POST", url, headers, payload, self.timeout
            )
        except ResponseTooLarge as exc:
            raise LLMError("LLM response exceeded the size limit") from exc
        except Exception as exc:  # noqa: BLE001 — fail closed, never leak key/body
            raise LLMError(f"LLM request failed ({type(exc).__name__})") from exc
        if len(raw) > self.max_response_bytes:
            raise LLMError("LLM response exceeded the size limit")
        if status != 200:
            # Never include the response body; it can echo the prompt.
            raise LLMError(f"LLM request failed (HTTP {status})")
        try:
            body = json.loads(raw.decode("utf-8", errors="replace"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise LLMError("LLM returned malformed JSON") from exc
        try:
            content = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError("LLM response is missing choices[0].message.content") from exc
        if not isinstance(content, str):
            raise LLMError("LLM response content is not a string")
        return content


class QuotaLLMClient:
    """Live LLM wrapper with a hard per-minute and per-UTC-day call budget.

    The planner already treats any LLM exception as "no gap-fill" and falls
    back to the deterministic parse, so an exhausted quota degrades safely:
    no request fails, the LLM is simply not consulted. The quota protects
    against runaway cost if the public web endpoint is abused.
    """

    is_live = True

    def __init__(
        self,
        inner: LLMClient,
        *,
        max_calls_per_minute: int,
        max_calls_per_day: int,
        clock=None,
    ):
        for label, value in (
            ("max_calls_per_minute", max_calls_per_minute),
            ("max_calls_per_day", max_calls_per_day),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise LLMError(f"{label} must be a positive integer")
        if not getattr(inner, "is_live", False):
            raise LLMError("QuotaLLMClient requires a live inner client")
        import threading
        import time

        self.inner = inner
        self.max_calls_per_minute = max_calls_per_minute
        self.max_calls_per_day = max_calls_per_day
        self._clock = clock or time.time
        self._lock = threading.Lock()
        self._minute_stamps: list[float] = []
        self._day: str | None = None
        self._day_count = 0
        self.calls_total = 0
        self.rejected_minute = 0
        self.rejected_day = 0

    def _reserve(self) -> None:
        from datetime import datetime, timezone

        with self._lock:
            now = float(self._clock())
            cutoff = now - 60.0
            self._minute_stamps = [stamp for stamp in self._minute_stamps if stamp > cutoff]
            day = datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d")
            if day != self._day:
                self._day = day
                self._day_count = 0
            if len(self._minute_stamps) >= self.max_calls_per_minute:
                self.rejected_minute += 1
                raise LLMError("LLM per-minute call quota exceeded")
            if self._day_count >= self.max_calls_per_day:
                self.rejected_day += 1
                raise LLMError("LLM daily call quota exceeded")
            self._minute_stamps.append(now)
            self._day_count += 1
            self.calls_total += 1

    def complete(self, system: str, user: str) -> str:
        self._reserve()
        return self.inner.complete(system, user)

    def stats(self) -> dict:
        from datetime import datetime, timezone

        with self._lock:
            now = float(self._clock())
            minute_used = len([s for s in self._minute_stamps if s > now - 60.0])
            day = datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d")
            day_used = self._day_count if day == self._day else 0
            return {
                "max_calls_per_minute": self.max_calls_per_minute,
                "max_calls_per_day": self.max_calls_per_day,
                "calls_this_minute": minute_used,
                "calls_today": day_used,
                "calls_total": self.calls_total,
                "rejected_minute": self.rejected_minute,
                "rejected_day": self.rejected_day,
            }


def _env_positive_int(name: str, default: int) -> int:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise LLMError(f"{name} must be a positive integer") from exc
    if value <= 0:
        raise LLMError(f"{name} must be a positive integer")
    return value


def get_llm_client() -> LLMClient:
    """Live quota-bounded client when a key is configured; deterministic mock otherwise."""
    api_key = os.environ.get("LLM_API_KEY") or os.environ.get("OPENAI_API_KEY")
    if not api_key:
        return MockLLMClient()
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    timeout = float(_env_positive_int("LLM_TIMEOUT_SEC", 30))
    max_tokens = _env_positive_int("LLM_MAX_TOKENS", 300)
    inner = OpenAICompatibleClient(
        api_key=api_key,
        base_url=base_url,
        model=model,
        timeout=timeout,
        max_tokens=max_tokens,
    )
    return QuotaLLMClient(
        inner,
        max_calls_per_minute=_env_positive_int("LLM_MAX_CALLS_PER_MINUTE", 20),
        max_calls_per_day=_env_positive_int("LLM_MAX_CALLS_PER_DAY", 500),
    )
