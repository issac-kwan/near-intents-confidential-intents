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
    ):
        if not isinstance(api_key, str) or not api_key.strip():
            raise LLMError("LLM_API_KEY is empty")
        if not isinstance(model, str) or not model.strip():
            raise LLMError("LLM_MODEL is empty")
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

    def complete(self, system: str, user: str) -> str:
        payload = json.dumps(
            {
                "model": self.model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                "temperature": 0,
            }
        ).encode("utf-8")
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


def get_llm_client() -> LLMClient:
    """Live client when a key is configured; deterministic mock otherwise."""
    api_key = os.environ.get("LLM_API_KEY") or os.environ.get("OPENAI_API_KEY")
    if not api_key:
        return MockLLMClient()
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    return OpenAICompatibleClient(api_key=api_key, base_url=base_url, model=model)
