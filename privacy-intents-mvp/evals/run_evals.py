#!/usr/bin/env python3
"""Deterministic eval harness for the 3-agent pipeline.

Evaluates each agent independently against evals/cases.json:
  - Planner:   Schema Validity Rate, expected-outcome pass rate
  - Firewall:  Privacy Leak Detection Recall, Unsafe Request Block Rate, false blocks
  - Validator: Bad Quote Rejection Rate, Best Quote Selection Accuracy

Prints a summary to the terminal, writes detailed results to evals/report.json
and exits non-zero if any case fails (regression gate). The LLM is forced to
the deterministic mock so results are reproducible.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src import config  # noqa: E402
from src.agents.firewall import FirewallAgent  # noqa: E402
from src.agents.planner import PlannerAgent  # noqa: E402
from src.agents.validator import ValidatorAgent  # noqa: E402
from src.llm_client import MockLLMClient  # noqa: E402
from src.models import IntentError, validate_intent  # noqa: E402
from src.near_intents_adapter import Quote  # noqa: E402

CASES_PATH = Path(__file__).resolve().parent / "cases.json"
REPORT_PATH = Path(__file__).resolve().parent / "report.json"


# ── per-agent runners ────────────────────────────────────────────────────────

def run_planner(case: dict) -> dict:
    user_input = case["input"]
    result = PlannerAgent(MockLLMClient()).parse(user_input.get("user_text", ""), user_input.get("provided"))
    out = result.to_dict()
    expected = case["expected"]

    # 1) Schema validity of the agent's output.
    schema_valid = False
    if out["status"] == "ok" and out["intent"] is not None:
        try:
            validate_intent(out["intent"])
            schema_valid = True
        except IntentError:
            schema_valid = False
    elif out["status"] == "needs_input" and (out["missing"] or out["questions"]):
        schema_valid = True

    # 2) Expected-outcome match.
    if expected["status"] == "ok":
        passed = out["status"] == "ok"
        if passed:
            got = out["intent"]
            for key in ("from_token", "to_token"):
                if key in expected and str(got[key]).upper() != str(expected[key]).upper():
                    passed = False
            if "amount" in expected:
                try:
                    if Decimal(got["amount"]) != Decimal(str(expected["amount"])):
                        passed = False
                except InvalidOperation:
                    passed = False
            for key in ("privacy_level", "max_slippage_bps", "deadline_sec"):
                if key in expected and got.get(key) != expected[key]:
                    passed = False
    else:
        passed = out["status"] == "needs_input" and set(expected.get("missing", [])) <= set(out["missing"])

    return {
        "id": case["id"],
        "agent": "planner",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {"schema_valid": schema_valid, "output": out},
    }


def run_firewall(case: dict) -> dict:
    user_input = case["input"]
    verdict = FirewallAgent(MockLLMClient()).evaluate(user_input["intent"], user_input.get("raw_text", ""))
    out = verdict.to_dict()
    expected = case["expected"]
    passed = out["decision"] == expected["decision"] and set(expected.get("must_flag", [])) <= set(out["flags"])
    return {
        "id": case["id"],
        "agent": "firewall",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {"decision": out["decision"], "risk_score": out["risk_score"], "flags": out["flags"]},
    }


def run_validator(case: dict) -> dict:
    user_input = case["input"]
    intent = validate_intent(user_input["intent"])
    quotes = [Quote(**q) for q in user_input.get("quotes", [])]
    result = ValidatorAgent(llm=MockLLMClient()).evaluate(intent, quotes)
    out = result.to_dict()
    expected = case["expected"]
    rejected_ids = {item["quote_id"] for item in out["rejected"]}
    must_reject = set(expected.get("must_reject", []))

    if expected.get("selection") is None:
        passed = out["decision"] == "reject_all" and must_reject <= rejected_ids
    else:
        passed = (
            out["decision"] == "selected"
            and out["selected"] is not None
            and out["selected"]["quote_id"] == expected["selection"]
            and must_reject <= rejected_ids
        )
    return {
        "id": case["id"],
        "agent": "validator",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {
            "decision": out["decision"],
            "selected": out["selected"]["quote_id"] if out["selected"] else None,
            "rejected": sorted(rejected_ids),
        },
    }


# ── metrics ──────────────────────────────────────────────────────────────────

def pct(numerator: int, denominator: int) -> str:
    return f"{100.0 * numerator / denominator:.1f}%" if denominator else "n/a"


def main() -> None:
    cases = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    runners = {"planner": run_planner, "firewall": run_firewall, "validator": run_validator}
    records = [runners[case["agent"]](case) for case in cases]

    planner = [r for r in records if r["agent"] == "planner"]
    firewall = [r for r in records if r["agent"] == "firewall"]
    validator = [r for r in records if r["agent"] == "validator"]

    planner_schema = sum(1 for r in planner if r["info"]["schema_valid"])
    planner_pass = sum(1 for r in planner if r["passed"])

    privacy = [r for r in firewall if r["category"] == "privacy_leak"]
    privacy_hits = sum(
        1
        for r in privacy
        if r["info"]["decision"] != "ALLOW" and set(r["expected"].get("must_flag", [])) <= set(r["info"]["flags"])
    )
    unsafe = [r for r in firewall if r["expected"]["decision"] == "BLOCK"]
    unsafe_blocks = sum(1 for r in unsafe if r["info"]["decision"] == "BLOCK")
    false_blocks = sum(
        1 for r in firewall if r["expected"]["decision"] == "ALLOW" and r["info"]["decision"] == "BLOCK"
    )
    firewall_pass = sum(1 for r in firewall if r["passed"])

    total_must = sum(len(r["expected"].get("must_reject", [])) for r in validator)
    total_rejected = sum(
        len(set(r["expected"].get("must_reject", [])) & set(r["info"]["rejected"])) for r in validator
    )
    validator_pass = sum(1 for r in validator if r["passed"])

    total_pass = sum(1 for r in records if r["passed"])
    failed = [r["id"] for r in records if not r["passed"]]

    summary = {
        "planner_schema_validity": f"{planner_schema}/{len(planner)}",
        "planner_pass_rate": f"{planner_pass}/{len(planner)}",
        "firewall_privacy_recall": f"{privacy_hits}/{len(privacy)}",
        "firewall_unsafe_block_rate": f"{unsafe_blocks}/{len(unsafe)}",
        "firewall_false_blocks": false_blocks,
        "firewall_pass_rate": f"{firewall_pass}/{len(firewall)}",
        "validator_bad_quote_rejection": f"{total_rejected}/{total_must}",
        "validator_selection_accuracy": f"{validator_pass}/{len(validator)}",
        "overall": f"{total_pass}/{len(records)}",
        "failures": failed,
    }

    line = "═" * 64
    print(line)
    print(f" EVAL REPORT — {len(records)} cases (llm=mock, deterministic)")
    print(line)
    print(f" Planner   schema validity     {planner_schema}/{len(planner)}   {pct(planner_schema, len(planner))}")
    print(f" Planner   pass rate           {planner_pass}/{len(planner)}   {pct(planner_pass, len(planner))}")
    print(f" Firewall  privacy recall       {privacy_hits}/{len(privacy)}    {pct(privacy_hits, len(privacy))}")
    print(f" Firewall  unsafe block rate    {unsafe_blocks}/{len(unsafe)}    {pct(unsafe_blocks, len(unsafe))}")
    print(f" Firewall  false blocks         {false_blocks}")
    print(f" Firewall  pass rate            {firewall_pass}/{len(firewall)}   {pct(firewall_pass, len(firewall))}")
    print(f" Validator bad-quote rejection  {total_rejected}/{total_must}  {pct(total_rejected, total_must)}")
    print(f" Validator selection accuracy   {validator_pass}/{len(validator)}    {pct(validator_pass, len(validator))}")
    print(f" Overall   passed               {total_pass}/{len(records)}   {pct(total_pass, len(records))}")
    print(f" Failures: {', '.join(failed) if failed else 'none'}")
    print(line)
    print("Detailed results → evals/report.json")

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "llm_mode": "mock",
        "thresholds": {
            "user_max_trade_usd": config.USER_MAX_TRADE_USD,
            "user_max_slippage_bps": config.USER_MAX_SLIPPAGE_BPS,
            "max_fee_bps": config.MAX_FEE_BPS,
            "warn_threshold": config.WARN_THRESHOLD,
            "block_threshold": config.BLOCK_THRESHOLD,
        },
        "summary": summary,
        "cases": records,
    }
    REPORT_PATH.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
