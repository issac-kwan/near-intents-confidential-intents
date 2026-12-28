#!/usr/bin/env python3
"""Latency benchmark for the 3-agent pipeline (mock + opt-in live dry quotes).

Default mode is offline, deterministic and fast:

    python3 evals/benchmark.py                    # mock pipeline, 200 iterations
    python3 evals/benchmark.py --iterations 500 --json

Live mode is opt-in and READ-ONLY — it calls the real Agent API dry-quote
endpoint via ``AgentApiAdapter`` (no live swap, no grant token, no funds move):

    python3 evals/benchmark.py --live --iterations 5
    SSL_CERT_FILE=/etc/ssl/cert.pem python3 evals/benchmark.py --live

Live mode requires ``NEAR_INTENTS_AGENT_API_KEY`` + ``AGENT_ID`` (from .env or
the environment) and a funded agent confidential balance for a clean quote.
It also measures the public ``/v1/tokens`` cache (cold vs TTL-cached hit).

The benchmark suppresses info-level structured logs (``MVP_LOG_LEVEL=warning``)
so timings measure pipeline work rather than stderr I/O.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src import config  # noqa: E402
from src.llm_client import MockLLMClient  # noqa: E402
from src.near_intents_adapter import MockNearIntentsAdapter  # noqa: E402
from src.pipeline import run_pipeline  # noqa: E402

DEFAULT_PROMPT = "Swap 100 USDC to BNB privately"
LIVE_DRY_QUOTE_PROMPT = "Swap 0.1 USDC to BNB privately with 1% slippage"


def percentile(sorted_values: list[float], pct: float) -> float:
    if not sorted_values:
        return 0.0
    if len(sorted_values) == 1:
        return sorted_values[0]
    rank = (len(sorted_values) - 1) * (pct / 100.0)
    lower = math.floor(rank)
    upper = math.ceil(rank)
    if lower == upper:
        return sorted_values[lower]
    weight = rank - lower
    return sorted_values[lower] * (1 - weight) + sorted_values[upper] * weight


def summarize(samples_ms: list[float]) -> dict:
    ordered = sorted(samples_ms)
    return {
        "samples": len(ordered),
        "min_ms": round(ordered[0], 3) if ordered else 0.0,
        "mean_ms": round(statistics.fmean(ordered), 3) if ordered else 0.0,
        "p50_ms": round(percentile(ordered, 50), 3),
        "p95_ms": round(percentile(ordered, 95), 3),
        "p99_ms": round(percentile(ordered, 99), 3),
        "max_ms": round(ordered[-1], 3) if ordered else 0.0,
    }


def run_mock(args) -> dict:
    adapter = MockNearIntentsAdapter()
    llm = MockLLMClient()
    # Warm-up (imports/caches/policy parsing) is excluded from samples.
    for _ in range(args.warmup):
        run_pipeline(DEFAULT_PROMPT, llm=llm, adapter=adapter, policy=args.policy)

    samples: list[float] = []
    statuses: dict[str, int] = {}
    for _ in range(args.iterations):
        started = time.perf_counter()
        result = run_pipeline(DEFAULT_PROMPT, llm=llm, adapter=adapter, policy=args.policy)
        samples.append((time.perf_counter() - started) * 1000.0)
        statuses[result.final_status] = statuses.get(result.final_status, 0) + 1

    return {
        "mode": "mock",
        "offline": True,
        "policy": config.active_profile(),
        "iterations": args.iterations,
        "summary_ms": summarize(samples),
        "final_statuses": statuses,
    }


def run_live(args) -> dict:
    from src.agent_api_adapter import AgentApiAdapter

    adapter = AgentApiAdapter(
        timeout=args.timeout,
        max_attempts=args.max_attempts,
        tokens_ttl=args.tokens_ttl,
    )
    readiness = adapter.readiness()
    if not readiness["ready"]:
        raise SystemExit(
            "Live benchmark requires Agent API credentials: "
            + ", ".join(readiness["reasons"])
        )

    token_samples: dict[str, float] = {}
    if not args.skip_token_cache:
        started = time.perf_counter()
        tokens = adapter.get_tokens()
        token_samples["cold_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
        started = time.perf_counter()
        cached = adapter.get_tokens()
        token_samples["cached_hit_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
        token_samples["token_count"] = len(tokens)  # type: ignore[assignment]
        if cached != tokens:
            raise SystemExit("token cache returned different data on hit")

    prompt = args.prompt or LIVE_DRY_QUOTE_PROMPT
    llm = MockLLMClient()
    for _ in range(args.warmup):
        run_pipeline(prompt, llm=llm, adapter=adapter, policy=args.policy)

    samples: list[float] = []
    statuses: dict[str, int] = {}
    failures = 0
    for _ in range(args.iterations):
        started = time.perf_counter()
        try:
            result = run_pipeline(prompt, llm=llm, adapter=adapter, policy=args.policy)
        except Exception as exc:  # noqa: BLE001 — report cleanly, never leak secrets
            failures += 1
            statuses[f"error:{type(exc).__name__}"] = (
                statuses.get(f"error:{type(exc).__name__}", 0) + 1
            )
            continue
        samples.append((time.perf_counter() - started) * 1000.0)
        statuses[result.final_status] = statuses.get(result.final_status, 0) + 1

    summary = {
        "mode": "live_dry_quote",
        "offline": False,
        "read_only": True,
        "live_execution": False,
        "policy": config.active_profile(),
        "iterations": args.iterations,
        "timeout_sec": args.timeout,
        "max_attempts": args.max_attempts,
        "tokens_ttl_sec": args.tokens_ttl,
        "token_cache": token_samples,
        "summary_ms": summarize(samples),
        "final_statuses": statuses,
        "failures": failures,
    }
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--live", action="store_true", help="opt-in: read-only live Agent API dry-quote benchmark")
    parser.add_argument("--iterations", type=int, default=None, help="timed iterations (default: 200 mock / 5 live)")
    parser.add_argument("--warmup", type=int, default=3, help="unmeasured warm-up runs (default: 3)")
    parser.add_argument("--policy", choices=sorted(config.available_profiles()), default="balanced_defi")
    parser.add_argument("--json", action="store_true", help="print the JSON report instead of a text summary")
    parser.add_argument("--prompt", default=None, help="override the benchmark input text")
    parser.add_argument("--timeout", type=float, default=20.0, help="live per-attempt timeout in seconds")
    parser.add_argument("--max-attempts", type=int, default=2, help="live attempts per call (bounded retries)")
    parser.add_argument("--tokens-ttl", type=float, default=300.0, help="live /v1/tokens cache TTL in seconds")
    parser.add_argument("--skip-token-cache", action="store_true", help="skip the /v1/tokens cache measurement")
    args = parser.parse_args()
    if args.iterations is None:
        args.iterations = 5 if args.live else 200

    if args.iterations <= 0 or args.iterations > 10_000:
        parser.error("--iterations must be between 1 and 10000")
    if args.warmup < 0:
        parser.error("--warmup must be >= 0")

    # Keep benchmark timings about pipeline work, not stderr log I/O.
    os.environ["MVP_LOG_LEVEL"] = os.environ.get("MVP_LOG_LEVEL", "warning")
    config.set_profile(args.policy)

    report = run_live(args) if args.live else run_mock(args)
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        summary = report["summary_ms"]
        print(f"mode: {report['mode']} · policy: {report['policy']} · iterations: {report['iterations']}")
        print(
            f"latency ms: p50={summary['p50_ms']} p95={summary['p95_ms']} "
            f"p99={summary['p99_ms']} mean={summary['mean_ms']} min={summary['min_ms']} max={summary['max_ms']}"
        )
        print(f"final statuses: {report['final_statuses']}")
        if args.live:
            print(f"token cache: {report.get('token_cache', {})}")
            print(f"failures: {report['failures']}")
    return 1 if args.live and report.get("failures", 0) else 0


if __name__ == "__main__":
    raise SystemExit(main())
