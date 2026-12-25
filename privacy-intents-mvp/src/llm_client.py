"""Clean wrapper around an OpenAI-compatible chat API, with a deterministic mock.

Mock mode is the default: with no `LLM_API_KEY` configured, `MockLLMClient`
returns an empty completion and every agent uses its deterministic rule-based
path — which is the mock implementation of the LLM's job. With a key set, the
same agents transparently use the live client (agents always re-validate LLM
output strictly and fail closed when it is malformed).
"""
from __future__ import annotations

import json
import os
import urllib.request
from typing import Protocol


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

    def __init__(self, api_key: str, base_url: str, model: str, timeout: int = 30):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout = timeout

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
        request = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.api_key}",
            },
        )
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            body = json.load(response)
        return body["choices"][0]["message"]["content"]


def get_llm_client() -> LLMClient:
    """Live client when a key is configured; deterministic mock otherwise."""
    api_key = os.environ.get("LLM_API_KEY") or os.environ.get("OPENAI_API_KEY")
    if not api_key:
        return MockLLMClient()
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    return OpenAICompatibleClient(api_key=api_key, base_url=base_url, model=model)
