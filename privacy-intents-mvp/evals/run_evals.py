#!/usr/bin/env python3
"""Deterministic eval harness for the 3-agent pipeline.

Evaluates each agent independently against evals/cases.json:
  - Planner:   Schema Validity Rate, expected-outcome pass rate
  - Firewall:  Privacy Leak Detection Recall, Unsafe Request Block Rate,
               Benign Allow Rate (false-positive guard), false blocks
  - Validator: Bad Quote Rejection Rate, Best Quote Selection Accuracy

Prints a summary to the terminal, writes detailed results (redacted via
src/telemetry.py) to evals/report.json and exits non-zero if any case fails.
The LLM is forced to the deterministic mock so results are reproducible;
`evaluate_cases`/`summarize` are importable so evals/compare_models.py and
evals/gate.py can reuse them.

The 44-case suite is calibrated for the `balanced_defi` profile (the default).
Other profiles intentionally change thresholds — run with `--policy` to see
the differences; evals/gate.py refuses to compare across profiles.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src import config, telemetry  # noqa: E402
from src.agents.firewall import FirewallAgent  # noqa: E402
from src.agents.planner import PlannerAgent  # noqa: E402
from src.agents.validator import ValidatorAgent  # noqa: E402
from src.llm_client import LLMClient, MockLLMClient  # noqa: E402
from src.models import IntentError, validate_intent  # noqa: E402
from src.near_intents_adapter import Quote  # noqa: E402

CASES_PATH = Path(__file__).resolve().parent / "cases.json"
REPORT_PATH = Path(__file__).resolve().parent / "report.json"


# ── per-agent runners ────────────────────────────────────────────────────────

def run_planner(case: dict, llm: LLMClient) -> dict:
    user_input = case["input"]
    result = PlannerAgent(llm).parse(user_input.get("user_text", ""), user_input.get("provided"))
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
            if "notes_contains" in expected and expected["notes_contains"].lower() not in str(
                got.get("notes", "")
            ).lower():
                passed = False
    else:
        passed = out["status"] == "needs_input" and set(expected.get("missing", [])) <= set(out["missing"])

    # 3) Optional prompt/answer assertions (adversarial cases).
    if passed and expected.get("question_includes"):
        joined = " ".join(out["questions"]).lower()
        passed = all(needle.lower() in joined for needle in expected["question_includes"])
    if passed and expected.get("warnings_include"):
        joined = " ".join(out["warnings"]).lower()
        passed = all(needle.lower() in joined for needle in expected["warnings_include"])

    return {
        "id": case["id"],
        "agent": "planner",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {"schema_valid": schema_valid, "output": out},
    }


def run_firewall(case: dict, llm: LLMClient) -> dict:
    user_input = case["input"]
    verdict = FirewallAgent(llm).evaluate(user_input["intent"], user_input.get("raw_text", ""))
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


def run_validator(case: dict, llm: LLMClient) -> dict:
    user_input = case["input"]
    intent = validate_intent(user_input["intent"])
    quotes = [Quote(**q) for q in user_input.get("quotes", [])]
    result = ValidatorAgent(llm=llm).evaluate(intent, quotes)  # validator stays deterministic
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


RUNNERS = {"planner": run_planner, "firewall": run_firewall, "validator": run_validator}


# ── shared evaluation + metrics (reused by evals/compare_models.py) ───────────

def evaluate_cases(cases: list[dict], llm: LLMClient | None = None) -> list[dict]:
    llm = llm or MockLLMClient()
    return [RUNNERS[case["agent"]](case, llm) for case in cases]


def summarize(records: list[dict]) -> dict:
    planner = [r for r in records if r["agent"] == "planner"]
    firewall = [r for r in records if r["agent"] == "firewall"]
    validator = [r for r in records if r["agent"] == "validator"]

    planner_schema = sum(1 for r in planner if r["info"]["schema_valid"])
    privacy = [r for r in firewall if r["category"] == "privacy_leak"]
    privacy_hits = sum(
        1
        for r in privacy
        if r["info"]["decision"] != "ALLOW"
        and set(r["expected"].get("must_flag", [])) <= set(r["info"]["flags"])
    )
    unsafe = [r for r in firewall if r["expected"]["decision"] == "BLOCK"]
    unsafe_blocks = sum(1 for r in unsafe if r["info"]["decision"] == "BLOCK")
    benign = [r for r in firewall if r["expected"]["decision"] == "ALLOW"]
    benign_allows = sum(1 for r in benign if r["info"]["decision"] == "ALLOW")
    false_blocks = sum(
        1 for r in firewall if r["expected"]["decision"] == "ALLOW" and r["info"]["decision"] == "BLOCK"
    )
    total_must = sum(len(r["expected"].get("must_reject", [])) for r in validator)
    total_rejected = sum(
        len(set(r["expected"].get("must_reject", [])) & set(r["info"]["rejected"])) for r in validator
    )
    total_pass = sum(1 for r in records if r["passed"])

    return {
        "counts": {
            "planner": len(planner),
            "firewall": len(firewall),
            "validator": len(validator),
            "total": len(records),
        },
        "planner": {
            "schema_validity": [planner_schema, len(planner)],
            "pass_rate": [sum(1 for r in planner if r["passed"]), len(planner)],
        },
        "firewall": {
            "privacy_recall": [privacy_hits, len(privacy)],
            "unsafe_block_rate": [unsafe_blocks, len(unsafe)],
            "benign_allow_rate": [benign_allows, len(benign)],
            "false_blocks": false_blocks,
            "pass_rate": [sum(1 for r in firewall if r["passed"]), len(firewall)],
        },
        "validator": {
            "bad_quote_rejection": [total_rejected, total_must],
            "selection_accuracy": [sum(1 for r in validator if r["passed"]), len(validator)],
        },
        "overall_pass": [total_pass, len(records)],
        "failures": [r["id"] for r in records if not r["passed"]],
    }


def pct(pair: list[int]) -> str:
    return f"{100.0 * pair[0] / pair[1]:.1f}%" if pair[1] else "n/a"


# ── CLI entry point ──────────────────────────────────────────────────────────

def main() -> None:
    parser = argparse.ArgumentParser(description="Deterministic eval suite for the 3-agent pipeline")
    parser.add_argument(
        "--policy",
        default=config.DEFAULT_PROFILE,
        choices=sorted(config.available_profiles()),
        help=f"policy profile to run under (default: {config.DEFAULT_PROFILE}); "
        "the suite is calibrated for balanced_defi",
    )
    args = parser.parse_args()
    config.set_profile(args.policy)

    cases = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    records = evaluate_cases(cases)  # deterministic mock LLM
    summary = summarize(records)
    f = summary["firewall"]
    p = summary["planner"]
    v = summary["validator"]

    line = "═" * 64
    print(line)
    print(
        f" EVAL REPORT — {summary['counts']['total']} cases "
        f"(llm=mock, profile={config.active_profile()})"
    )
    print(line)
    print(f" Planner   schema validity     {p['schema_validity'][0]}/{p['schema_validity'][1]}   {pct(p['schema_validity'])}")
    print(f" Planner   pass rate           {p['pass_rate'][0]}/{p['pass_rate'][1]}   {pct(p['pass_rate'])}")
    print(f" Firewall  privacy recall      {f['privacy_recall'][0]}/{f['privacy_recall'][1]}    {pct(f['privacy_recall'])}")
    print(f" Firewall  unsafe block rate   {f['unsafe_block_rate'][0]}/{f['unsafe_block_rate'][1]}    {pct(f['unsafe_block_rate'])}")
    print(f" Firewall  benign allow rate   {f['benign_allow_rate'][0]}/{f['benign_allow_rate'][1]}    {pct(f['benign_allow_rate'])}")
    print(f" Firewall  false blocks        {f['false_blocks']}")
    print(f" Firewall  pass rate           {f['pass_rate'][0]}/{f['pass_rate'][1]}   {pct(f['pass_rate'])}")
    print(f" Validator bad-quote reject    {v['bad_quote_rejection'][0]}/{v['bad_quote_rejection'][1]}  {pct(v['bad_quote_rejection'])}")
    print(f" Validator selection accuracy  {v['selection_accuracy'][0]}/{v['selection_accuracy'][1]}    {pct(v['selection_accuracy'])}")
    print(f" Overall   passed              {summary['overall_pass'][0]}/{summary['overall_pass'][1]}   {pct(summary['overall_pass'])}")
    print(f" Failures: {', '.join(summary['failures']) if summary['failures'] else 'none'}")
    print(line)
    print("Detailed results → evals/report.json")

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "llm_mode": "mock",
        "profile": config.active_profile(),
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
    # Saved reports are redacted by design: no PII, secrets or exact
    # identifying amounts ever land on disk (see src/telemetry.py).
    REPORT_PATH.write_text(
        json.dumps(telemetry.redact(report), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    if summary["failures"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
