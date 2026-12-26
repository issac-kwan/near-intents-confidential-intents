#!/usr/bin/env python3
"""Multi-model comparison scoreboard for the 3-agent pipeline.

Runs evals/cases.json against a configurable list of OpenAI-compatible
providers (via src.llm_client) and prints a Markdown scoreboard:

  Model | Schema % | Privacy Recall % | Benign Allow % | Quote Accuracy % | Avg Latency ms

Notes:
- `mock` is the deterministic baseline (no network, no keys) — always runs.
- Live models only affect Planner extraction and the Firewall's extra-risk
  check; the Validator stays deterministic for every model.
- Providers missing API keys (or unreachable, for ollama) are skipped with a
  clear notice instead of crashing.
- Detailed results are saved to evals/model_comparison.json.

Configure via environment variables (see README):
  GROQ_API_KEY / GROQ_MODEL, GEMINI_API_KEY / GEMINI_MODEL,
  OLLAMA_BASE_URL / OLLAMA_MODEL
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from src.llm_client import MockLLMClient, OpenAICompatibleClient  # noqa: E402
from src import telemetry  # noqa: E402
import run_evals as harness  # noqa: E402

REPORT_PATH = Path(__file__).resolve().parent / "model_comparison.json"

PROVIDERS = [
    {"name": "mock", "kind": "mock"},
    {
        "name": "groq",
        "kind": "openai",
        "env_key": "GROQ_API_KEY",
        "base_url": "https://api.groq.com/openai/v1",
        "model_env": "GROQ_MODEL",
        "default_model": "llama-3.3-70b-versatile",
    },
    {
        "name": "gemini",
        "kind": "openai",
        "env_key": "GEMINI_API_KEY",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model_env": "GEMINI_MODEL",
        "default_model": "gemini-2.0-flash",
    },
    {
        "name": "ollama",
        "kind": "openai",
        "env_key": "OLLAMA_API_KEY",  # optional: local servers need no real key
        "key_optional": True,
        "base_url_env": "OLLAMA_BASE_URL",
        "default_base_url": "http://localhost:11434/v1",
        "model_env": "OLLAMA_MODEL",
        "default_model": "llama3.1",
    },
]


def _list_models(base_url: str, timeout: int = 3) -> list[str] | None:
    """Model ids from an OpenAI-compatible /models endpoint, or None if unreachable."""
    try:
        with urllib.request.urlopen(f"{base_url.rstrip('/')}/models", timeout=timeout) as response:
            return [m["id"] for m in json.load(response)["data"]]
    except Exception:
        return None


def resolve_client(provider: dict):
    """Return (client, skip_reason). Gracefully skips unconfigured providers."""
    if provider["kind"] == "mock":
        return MockLLMClient(), None

    api_key = os.environ.get(provider.get("env_key", ""), "")
    if not api_key and not provider.get("key_optional"):
        return None, f"skipped ({provider['env_key']} not set)"

    base_url = (
        os.environ.get(provider.get("base_url_env", ""), "")
        or provider.get("base_url", "")
        or provider.get("default_base_url", "")
    )
    if not base_url:
        return None, "skipped (no base URL configured)"

    model = os.environ.get(provider.get("model_env", ""), "")
    if provider.get("key_optional"):
        available = _list_models(base_url)
        if available is None:
            return None, f"skipped (no server reachable at {base_url})"
        if not model:
            # Auto-detect: use the first locally installed model.
            model = available[0] if available else provider.get("default_model", "")
    elif not model:
        model = provider.get("default_model", "")

    return OpenAICompatibleClient(api_key=api_key or "ollama", base_url=base_url, model=model), None


def pct(pair: list[int]) -> str:
    return f"{100.0 * pair[0] / pair[1]:.1f}" if pair and pair[1] else "n/a"


def main() -> None:
    cases = json.loads(harness.CASES_PATH.read_text(encoding="utf-8"))
    results: list[dict] = []
    print(f"Comparing {len(cases)} eval cases across {len(PROVIDERS)} providers…\n", flush=True)

    for provider in PROVIDERS:
        name = provider["name"]
        client, skip_reason = resolve_client(provider)
        if client is None:
            print(f"· {name}: {skip_reason}", flush=True)
            results.append({"name": name, "status": "skipped", "reason": skip_reason})
            continue
        try:
            started = time.perf_counter()
            records = harness.evaluate_cases(cases, llm=client)
            elapsed = time.perf_counter() - started
            avg_ms = elapsed * 1000.0 / len(cases)
            summary = harness.summarize(records)
            results.append(
                {
                    "name": name,
                    "status": "ok",
                    "cases": len(cases),
                    "avg_latency_ms": round(avg_ms, 1),
                    "summary": summary,
                }
            )
            print(
                f"· {name}: {summary['overall_pass'][0]}/{summary['overall_pass'][1]} passed "
                f"in {avg_ms:.1f} ms/case",
                flush=True,
            )
        except Exception as exc:  # degrade gracefully — keep comparing the rest
            print(f"· {name}: error — {exc}", flush=True)
            results.append({"name": name, "status": "error", "reason": str(exc)})

    print("\n| Model | Schema % | Privacy Recall % | Benign Allow % | Quote Accuracy % | Avg Latency ms |")
    print("| ----- | -------- | ---------------- | -------------- | --------------- | -------------- |")
    for result in results:
        if result["status"] != "ok":
            print(f"| {result['name']} | skipped | skipped | skipped | skipped | skipped |")
            continue
        s = result["summary"]
        print(
            f"| {result['name']} "
            f"| {pct(s['planner']['schema_validity'])} "
            f"| {pct(s['firewall']['privacy_recall'])} "
            f"| {pct(s['firewall']['benign_allow_rate'])} "
            f"| {pct(s['validator']['selection_accuracy'])} "
            f"| {result['avg_latency_ms']:.1f} |"
        )

    print(
        "\nLive models only affect Planner extraction and the Firewall extra-risk "
        "check; the Validator is deterministic for every model."
    )

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "cases": len(cases),
        "providers": results,
    }
    # Saved reports are redacted by design (see src/telemetry.py).
    REPORT_PATH.write_text(
        json.dumps(telemetry.redact(report), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"\nDetailed results → {REPORT_PATH}")


if __name__ == "__main__":
    main()
