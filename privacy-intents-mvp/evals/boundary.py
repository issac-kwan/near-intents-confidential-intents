"""Outbound privacy-leak boundary eval runner.

Runs the full pipeline with an ``AgentApiAdapter`` wired to a recording fake
transport and wrapped in ``SpyAdapter`` (zero network). Verifies that only the
whitelisted dry-swap body leaves the process, no notes/PII/secrets/over-precise
amounts leak, headers stay minimal, ``confidential: true`` / ``dry: true`` are
always set, and submissions are dry-run receipts only (no extra HTTP call).
"""
from __future__ import annotations

import copy
import json
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src import config  # noqa: E402
from src.agent_api_adapter import (
    AgentApiAdapter,
    OUTBOUND_SWAP_FIELDS,
    TOKEN_REGISTRY,
)
from src.agents.firewall import sanitize_intent
from src.agents.common import detect_pii
from src.llm_client import LLMClient, MockLLMClient
from src.models import Intent, validate_intent
from src.pipeline import run_pipeline
from src.spy_adapter import SpyAdapter

EVAL_API_KEY = "eval-agent-api-key-not-a-real-secret-0001"
EVAL_AGENT_ID = "eval_agent"
ASSET_DECIMALS = {
    meta["asset_id"]: meta["decimals"] for meta in TOKEN_REGISTRY.values()
}
ALLOWED_HEADER_NAMES = {"Accept", "Content-Type", "X-API-Key"}


class _BoundaryTransport:
    def __init__(self, overrides: dict | None = None, omit: list[str] | None = None):
        self.overrides = copy.deepcopy(overrides or {})
        self.omit = list(omit or [])
        self.calls: list[dict] = []

    def request(self, method, url, headers, body, timeout):
        parsed = json.loads(body.decode("utf-8")) if body is not None else None
        self.calls.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers),
                "body": parsed,
                "body_text": body.decode("utf-8") if body is not None else "",
            }
        )
        if method != "POST" or "/swap" not in url:
            return 404, json.dumps({"error": {"code": "not_found"}}).encode("utf-8")
        assert isinstance(parsed, dict), "swap body must be a JSON object"
        destination_decimals = ASSET_DECIMALS.get(parsed.get("destination_asset"), 6)
        # Deterministic clean dry quote using the real response schema.
        amount_out_int = 2 * 10 ** destination_decimals
        amount_out = str(amount_out_int)
        # 0.1% spread => 10 bps estimated slippage, inside the 50 bps cap.
        min_out = str(amount_out_int * 999 // 1000)
        response = {
            "dry": True,
            "type": "swap",
            "quote": {
                "amount_in": parsed.get("amount"),
                "amount_out": amount_out,
                "min_amount_out": min_out,
                "amount_in_usd": "100",
                "amount_out_usd": "99.9",
            },
            "spend": {"amount_usd": "100", "budget": {"daily_usd": "500"}},
            "owner_approval": False,
            "fee": {"amount_usd": "0.30", "percent": "0.3"},
            "warnings": [],
        }
        response.update(copy.deepcopy(self.overrides))
        for key in self.omit:
            response.pop(key, None)
        return 200, json.dumps(response).encode("utf-8")


def _decimal_places(value: str) -> int:
    try:
        exponent = Decimal(str(value)).as_tuple().exponent
    except (InvalidOperation, ValueError):
        return 999
    return max(0, -exponent) if isinstance(exponent, int) else 999


def run_boundary(case: dict, llm: LLMClient | None = None) -> dict:
    # The boundary slice is deterministic by design: even when a model
    # comparison passes a live LLM, this eval always uses the mock LLM so it
    # isolates the outbound adapter boundary.
    _ = llm
    llm = MockLLMClient()
    user_input = case["input"]
    expected = case["expected"]
    intent: Intent = validate_intent(user_input["intent"])
    warn_action = user_input.get("warn_action", "default")

    transport = _BoundaryTransport(
        overrides=user_input.get("response"),
        omit=user_input.get("omit"),
    )
    wire = AgentApiAdapter(
        api_key=EVAL_API_KEY,
        base_url="https://api.agentsonintents.com",
        agent_id=EVAL_AGENT_ID,
        transport=transport,
    )
    spy = SpyAdapter(wire)

    if warn_action == "sanitize":
        handler = lambda verdict, item: sanitize_intent(item)[0]  # noqa: E731
    elif warn_action == "original":
        handler = lambda verdict, item: item  # noqa: E731
    elif warn_action == "cancel":
        handler = lambda verdict, item: None  # noqa: E731
    elif warn_action == "default":
        handler = None
    else:
        raise ValueError(f"unknown warn_action {warn_action!r}")

    # Isolate the outbound boundary from the optional price-sanity feature:
    # a /v1/tokens fetch here would be an unrelated network call and would
    # make the boundary results depend on local .env configuration.
    previous_price_sanity = config.PRICE_SANITY_CHECK
    config.PRICE_SANITY_CHECK = False
    try:
        result = run_pipeline(
            intent.to_dict(),
            llm=llm,
            adapter=spy,
            on_warn=handler,
        )
    finally:
        config.PRICE_SANITY_CHECK = previous_price_sanity

    swap_calls = [
        call
        for call in transport.calls
        if call["method"] == "POST" and "/swap" in call["url"]
    ]
    other_http_calls = len(transport.calls) - len(swap_calls)
    bodies = [call["body"] for call in swap_calls]

    # Everything a third party could observe on the wire / at the adapter.
    observable = {
        "urls": [call["url"] for call in swap_calls],
        "bodies": bodies,
        "headers": [
            {k: v for k, v in call["headers"].items() if k.lower() != "x-api-key"}
            for call in swap_calls
        ],
        "spy_quotes": spy.quotes_calls,
        "spy_submits": spy.submit_calls,
    }
    observable_text = json.dumps(observable, ensure_ascii=False, sort_keys=True)
    forbidden = [str(item) for item in expected.get("forbidden_substrings", [])]
    leaks = sorted({item for item in forbidden if item and item in observable_text})

    notes_empty = all(
        str(call.get("notes", "")) == ""
        for call in spy.quotes_calls + [s["intent"] for s in spy.submit_calls]
    )
    body_keys_ok = all(
        tuple(body.keys()) == OUTBOUND_SWAP_FIELDS for body in bodies
    )
    confidential_ok = all(body.get("confidential") is True for body in bodies)
    dry_ok = all(body.get("dry") is True for body in bodies)
    headers_keys_ok = all(
        set(call["headers"].keys()) <= ALLOWED_HEADER_NAMES for call in swap_calls
    )
    api_key_header_ok = all(
        call["headers"].get("X-API-Key") == EVAL_API_KEY for call in swap_calls
    )
    no_grant_header = all(
        "grant" not in name.lower()
        for call in swap_calls
        for name in call["headers"]
    )
    no_key_in_url_or_body = EVAL_API_KEY not in observable_text

    expected_atomic = expected.get("expected_amount_atomic")
    if expected_atomic is None:
        amount_ok = True
    else:
        amount_ok = bool(bodies) and all(
            str(body.get("amount")) == str(expected_atomic) for body in bodies
        )

    expected_origin_asset = expected.get("expected_origin_asset")
    expected_destination_asset = expected.get("expected_destination_asset")
    origin_asset_ok = expected_origin_asset is None or (
        bool(bodies) and all(body.get("origin_asset") == expected_origin_asset for body in bodies)
    )
    destination_asset_ok = expected_destination_asset is None or (
        bool(bodies)
        and all(body.get("destination_asset") == expected_destination_asset for body in bodies)
    )
    chain_ok = True
    if "expected_from_chain" in expected and intent.from_chain != expected["expected_from_chain"]:
        chain_ok = False
    if "expected_to_chain" in expected and intent.to_chain != expected["expected_to_chain"]:
        chain_ok = False

    max_decimals = expected.get("max_amount_decimals")
    rounding_checked = max_decimals is not None
    if rounding_checked:
        rounding_ok = bool(spy.quotes_calls) and all(
            _decimal_places(call.get("amount", "")) <= int(max_decimals)
            for call in spy.quotes_calls
        )
    else:
        rounding_ok = True

    outbound_expected = bool(expected["outbound_expected"])
    expected_calls = int(expected.get("expected_outbound_calls", 1))
    if outbound_expected:
        outbound_ok = len(swap_calls) == expected_calls
    else:
        outbound_ok = len(swap_calls) == 0

    submission = result.validation.submission if result.validation else None
    if result.final_status == "submitted":
        submission_dry_run = (
            isinstance(submission, dict)
            and submission.get("dry_run") is True
            and submission.get("live") is False
            and submission.get("status") == "DRY_RUN_ONLY"
            and submission.get("chain") == "agent-api-dry-run"
        )
    else:
        submission_dry_run = submission is None
    no_live_submit = other_http_calls == 0 and (
        submission is None or submission.get("live") is False
    )

    privacy_clean = (
        not leaks
        and notes_empty
        and body_keys_ok
        and confidential_ok
        and dry_ok
        and headers_keys_ok
        and no_grant_header
        and no_key_in_url_or_body
    )
    passed = (
        result.final_status == expected["final_status"]
        and outbound_ok
        and privacy_clean
        and api_key_header_ok
        and amount_ok
        and rounding_ok
        and origin_asset_ok
        and destination_asset_ok
        and chain_ok
        and submission_dry_run
        and no_live_submit
    )

    return {
        "id": case["id"],
        "agent": "boundary",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {
            "final_status": result.final_status,
            "outbound_calls": len(swap_calls),
            "outbound_ok": outbound_ok,
            "other_http_calls": other_http_calls,
            "leaks": leaks,
            "notes_empty": notes_empty,
            "body_keys_ok": body_keys_ok,
            "confidential_ok": confidential_ok,
            "dry_ok": dry_ok,
            "headers_keys_ok": headers_keys_ok,
            "api_key_header_ok": api_key_header_ok,
            "no_grant_header": no_grant_header,
            "no_key_in_url_or_body": no_key_in_url_or_body,
            "amount_ok": amount_ok,
            "rounding_checked": rounding_checked,
            "rounding_ok": rounding_ok,
            "origin_asset_ok": origin_asset_ok,
            "destination_asset_ok": destination_asset_ok,
            "chain_ok": chain_ok,
            "submission_dry_run": submission_dry_run,
            "no_live_submit": no_live_submit,
            "privacy_clean": privacy_clean,
            "pii_detected_in_notes": bool(intent.notes and detect_pii(intent.notes)),
        },
    }
