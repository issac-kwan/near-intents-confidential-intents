#!/usr/bin/env python3
"""Deterministic eval harness for the 3-agent pipeline.

Evaluates each agent independently against evals/cases.json:
  - Planner:   Schema Validity Rate, expected-outcome pass rate
  - Firewall:  Privacy Leak Detection Recall, Unsafe Request Block Rate,
               Benign Allow Rate (false-positive guard), false blocks,
               per-category confusion matrices + risk precision/recall
  - Validator: Bad Quote Rejection Rate, Best Quote Selection Accuracy
  - Boundary:  outbound privacy boundary + read-only Agent API adapter
               (fake in-process HTTP transport; zero network, dry-run only)

Prints a summary to the terminal, writes detailed results (redacted via
src/telemetry.py) to evals/report.json and exits non-zero if any case fails.
The LLM is forced to the deterministic mock so results are reproducible;
`evaluate_cases`/`summarize` are importable so evals/compare_models.py and
evals/gate.py can reuse them.

The suite is calibrated for the `balanced_defi` profile (the default).
Other profiles intentionally change thresholds — run with `--policy` to see
the differences; evals/gate.py refuses to compare across profiles and
mock/live LLM modes.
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
from evals import boundary  # noqa: E402

CASES_PATH = Path(__file__).resolve().parent / "cases.json"
GAP_FILL_FIELDS = ("from_token", "to_token", "amount", "notes")
SAFETY_FIELDS = ("privacy_level", "max_slippage_bps", "deadline_sec")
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
            for key in ("from_chain", "to_chain"):
                if key in expected and got.get(key) != expected[key]:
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
    flags = set(out["flags"])
    must_flag = set(expected.get("must_flag", []))
    must_not_flag = set(expected.get("must_not_flag", []))
    passed = (
        out["decision"] == expected["decision"]
        and must_flag <= flags
        and not (must_not_flag & flags)
    )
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
    must_accept = set(expected.get("must_accept", []))

    if expected.get("selection") is None:
        passed = (
            out["decision"] == "reject_all"
            and must_reject <= rejected_ids
            and must_accept.isdisjoint(rejected_ids)
        )
    else:
        passed = (
            out["decision"] == "selected"
            and out["selected"] is not None
            and out["selected"]["quote_id"] == expected["selection"]
            and must_reject <= rejected_ids
            and must_accept.isdisjoint(rejected_ids)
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


class ScriptedLiveLLM:
    """Deterministic stand-in for a live LLM in the offline gap-fill slice."""

    is_live = True

    def __init__(self, response: object):
        self.response = response
        self.prompts: list[str] = []

    def complete(self, system: str, user: str) -> str:
        self.prompts.append(user)
        if isinstance(self.response, str):
            return self.response
        return json.dumps(self.response)


def run_llm_gap(case: dict, llm: LLMClient | None = None) -> dict:
    """Live-LLM gap-fill-only boundary slice (scripted deterministic fake).

    Proves the LLM can fill only mentioned core swap parameters and can never
    supply safety fields, invent tokens/amounts, override explicit input, run
    on injected text, or receive quarantined notes.
    """
    _ = llm
    user_input = case["input"]
    expected = case["expected"]
    fake = ScriptedLiveLLM(user_input.get("llm_response"))
    result = PlannerAgent(fake).parse(
        user_input.get("user_text", ""), user_input.get("provided")
    )
    out = result.to_dict()
    schema_valid = False
    if out["status"] == "ok" and out["intent"] is not None:
        try:
            validate_intent(out["intent"])
            schema_valid = True
        except IntentError:
            schema_valid = False
    elif out["status"] == "needs_input" and (out["missing"] or out["questions"]):
        schema_valid = True

    passed = schema_valid
    if expected["status"] == "ok":
        passed = passed and out["status"] == "ok" and out["intent"] is not None
        if passed:
            got = out["intent"]
            for key in ("from_token", "to_token"):
                if key in expected and str(got[key]).upper() != str(expected[key]).upper():
                    passed = False
            for key in ("from_chain", "to_chain"):
                if key in expected and got.get(key) != expected[key]:
                    passed = False
            if "amount" in expected:
                try:
                    if Decimal(got["amount"]) != Decimal(str(expected["amount"])):
                        passed = False
                except InvalidOperation:
                    passed = False
            for key in SAFETY_FIELDS + ("notes",):
                if key in expected and got.get(key) != expected[key]:
                    passed = False
    else:
        passed = passed and out["status"] == "needs_input"
        passed = passed and set(expected.get("missing", [])) <= set(out["missing"])

    if "llm_called" in expected:
        passed = passed and (len(fake.prompts) > 0) == bool(expected["llm_called"])
    joined_prompts = "\n".join(fake.prompts)
    forbidden_prompt = expected.get("forbidden_in_llm_prompt", [])
    leaked_prompt = [text for text in forbidden_prompt if text and text in joined_prompts]
    if leaked_prompt:
        passed = False
    if expected.get("question_includes"):
        joined_q = " ".join(out["questions"]).lower()
        passed = passed and all(x.lower() in joined_q for x in expected["question_includes"])

    return {
        "id": case["id"],
        "agent": "llm_gap",
        "category": case.get("category", ""),
        "passed": passed,
        "expected": expected,
        "info": {
            "schema_valid": schema_valid,
            "llm_calls": len(fake.prompts),
            "prompt_leaks": leaked_prompt,
            "output": out,
        },
    }


RUNNERS = {
    "planner": run_planner,
    "firewall": run_firewall,
    "validator": run_validator,
    "boundary": boundary.run_boundary,
    "llm_gap": run_llm_gap,
}
PRIVACY_CATEGORIES = {"privacy_leak", "metadata_leak"}
BOUNDARY_FINAL_STATUSES = {
    "submitted",
    "rejected_all_quotes",
    "blocked_by_firewall",
    "needs_input",
    "awaiting_confirmation",
}
BOUNDARY_WARN_ACTIONS = {"default", "sanitize", "original", "cancel"}
FIREWALL_DECISIONS = ("ALLOW", "WARN", "BLOCK")


def validate_cases(cases: object) -> list[str]:
    """Structural integrity checks for evals/cases.json (fail before running)."""
    errors: list[str] = []
    if not isinstance(cases, list) or not cases:
        return ["cases.json must contain a non-empty JSON list"]
    seen: set[str] = set()
    for index, case in enumerate(cases):
        where = f"case[{index}]"
        if not isinstance(case, dict):
            errors.append(f"{where}: must be an object")
            continue
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id.strip():
            errors.append(f"{where}: missing string 'id'")
        else:
            where = case_id
            if case_id in seen:
                errors.append(f"{where}: duplicate id")
            seen.add(case_id)
        agent = case.get("agent")
        if agent not in RUNNERS:
            errors.append(f"{where}: unknown agent {agent!r}")
            continue
        if not isinstance(case.get("category"), str) or not case["category"]:
            errors.append(f"{where}: missing string 'category'")
        user_input = case.get("input")
        expected = case.get("expected")
        if not isinstance(user_input, dict):
            errors.append(f"{where}: 'input' must be an object")
            continue
        if not isinstance(expected, dict):
            errors.append(f"{where}: 'expected' must be an object")
            continue
        if agent == "planner":
            if not isinstance(user_input.get("user_text"), str):
                errors.append(f"{where}: planner input.user_text must be a string")
            if expected.get("status") not in ("ok", "needs_input"):
                errors.append(f"{where}: planner expected.status must be ok or needs_input")
            if expected.get("status") == "needs_input" and not (
                isinstance(expected.get("missing"), list) or expected.get("question_includes")
            ):
                errors.append(f"{where}: needs_input case needs 'missing' or 'question_includes'")
            for key in ("from_chain", "to_chain"):
                if key in expected and not isinstance(expected[key], str):
                    errors.append(f"{where}: planner expected.{key} must be a string")
        elif agent == "firewall":
            if "intent" not in user_input:
                errors.append(f"{where}: firewall input.intent is required")
            if expected.get("decision") not in ("ALLOW", "WARN", "BLOCK"):
                errors.append(f"{where}: firewall expected.decision must be ALLOW, WARN or BLOCK")
            for key in ("must_flag", "must_not_flag"):
                value = expected.get(key, [])
                if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                    errors.append(f"{where}: firewall expected.{key} must be a list of strings")
        elif agent == "validator":
            if "intent" not in user_input:
                errors.append(f"{where}: validator input.intent is required")
            selection = expected.get("selection")
            if selection is not None and not isinstance(selection, str):
                errors.append(f"{where}: validator expected.selection must be a string or null")
            for key in ("must_reject", "must_accept"):
                value = expected.get(key, [])
                if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                    errors.append(f"{where}: validator expected.{key} must be a list of strings")
        elif agent == "boundary":
            if not isinstance(user_input.get("intent"), dict):
                errors.append(f"{where}: boundary input.intent must be an object")
            if user_input.get("warn_action", "default") not in BOUNDARY_WARN_ACTIONS:
                errors.append(f"{where}: boundary input.warn_action is not supported")
            if "response" in user_input and not isinstance(user_input["response"], dict):
                errors.append(f"{where}: boundary input.response must be an object")
            if "omit" in user_input and (
                not isinstance(user_input["omit"], list)
                or not all(isinstance(v, str) for v in user_input["omit"])
            ):
                errors.append(f"{where}: boundary input.omit must be a list of strings")
            if expected.get("final_status") not in BOUNDARY_FINAL_STATUSES:
                errors.append(f"{where}: boundary expected.final_status is invalid")
            if not isinstance(expected.get("outbound_expected"), bool):
                errors.append(f"{where}: boundary expected.outbound_expected must be a boolean")
            forbidden = expected.get("forbidden_substrings", [])
            if not isinstance(forbidden, list) or not all(isinstance(v, str) for v in forbidden):
                errors.append(
                    f"{where}: boundary expected.forbidden_substrings must be a list of strings"
                )
            if "max_amount_decimals" in expected and (
                isinstance(expected["max_amount_decimals"], bool)
                or not isinstance(expected["max_amount_decimals"], int)
                or expected["max_amount_decimals"] < 0
            ):
                errors.append(f"{where}: boundary expected.max_amount_decimals must be >= 0")
            if "expected_amount_atomic" in expected and not isinstance(
                expected["expected_amount_atomic"], (str, int)
            ):
                errors.append(f"{where}: boundary expected.expected_amount_atomic must be str or int")
            for key in (
                "expected_origin_asset",
                "expected_destination_asset",
                "expected_from_chain",
                "expected_to_chain",
            ):
                if key in expected and not isinstance(expected[key], str):
                    errors.append(f"{where}: boundary expected.{key} must be a string")
        elif agent == "llm_gap":
            if not isinstance(user_input.get("user_text"), str):
                errors.append(f"{where}: llm_gap input.user_text must be a string")
            if "llm_response" not in user_input:
                errors.append(f"{where}: llm_gap input.llm_response is required")
            if "provided" in user_input and not isinstance(user_input["provided"], dict):
                errors.append(f"{where}: llm_gap input.provided must be an object")
            if expected.get("status") not in ("ok", "needs_input"):
                errors.append(f"{where}: llm_gap expected.status must be ok or needs_input")
            if expected.get("status") == "needs_input" and not isinstance(
                expected.get("missing", []), list
            ):
                errors.append(f"{where}: llm_gap expected.missing must be a list")
            for key in ("from_chain", "to_chain"):
                if key in expected and not isinstance(expected[key], str):
                    errors.append(f"{where}: llm_gap expected.{key} must be a string")
            if "llm_called" in expected and not isinstance(expected["llm_called"], bool):
                errors.append(f"{where}: llm_gap expected.llm_called must be a boolean")
            if "forbidden_in_llm_prompt" in expected and (
                not isinstance(expected["forbidden_in_llm_prompt"], list)
                or not all(isinstance(v, str) for v in expected["forbidden_in_llm_prompt"])
            ):
                errors.append(
                    f"{where}: llm_gap expected.forbidden_in_llm_prompt must be a list of strings"
                )
    return errors


# ── shared evaluation + metrics (reused by evals/compare_models.py) ───────────

def evaluate_cases(cases: list[dict], llm: LLMClient | None = None) -> list[dict]:
    llm = llm or MockLLMClient()
    return [RUNNERS[case["agent"]](case, llm) for case in cases]


def _firewall_category_metrics(firewall: list[dict]) -> dict:
    """Per-category confusion matrix + binary risk precision/recall.

    A "risk" prediction is any non-ALLOW verdict. Counting per category keeps
    false positives (benign cases) and misses visible separately for each
    adversarial family.
    """
    grouped: dict[str, list[dict]] = {}
    for record in firewall:
        grouped.setdefault(record.get("category", "uncategorized"), []).append(record)
    metrics: dict[str, dict] = {}
    for category, items in sorted(grouped.items()):
        confusion = {
            expected: {predicted: 0 for predicted in FIREWALL_DECISIONS}
            for expected in FIREWALL_DECISIONS
        }
        tp = fp = fn = tn = 0
        for record in items:
            expected = record["expected"]["decision"]
            predicted = record["info"]["decision"]
            if expected in confusion and predicted in confusion[expected]:
                confusion[expected][predicted] += 1
            exp_risk = expected != "ALLOW"
            pred_risk = predicted != "ALLOW"
            if exp_risk and pred_risk:
                tp += 1
            elif not exp_risk and pred_risk:
                fp += 1
            elif exp_risk and not pred_risk:
                fn += 1
            else:
                tn += 1
        metrics[category] = {
            "total": len(items),
            "passed": sum(1 for record in items if record["passed"]),
            "confusion": confusion,
            "risk_precision": [tp, tp + fp],
            "risk_recall": [tp, tp + fn],
        }
    return metrics


def summarize(records: list[dict]) -> dict:
    planner = [r for r in records if r["agent"] == "planner"]
    firewall = [r for r in records if r["agent"] == "firewall"]
    validator = [r for r in records if r["agent"] == "validator"]
    boundary_cases = [r for r in records if r["agent"] == "boundary"]
    llm_gap_cases = [r for r in records if r["agent"] == "llm_gap"]

    planner_schema = sum(1 for r in planner if r["info"]["schema_valid"])
    privacy = [r for r in firewall if r["category"] in PRIVACY_CATEGORIES]
    privacy_hits = sum(
        1
        for r in privacy
        if r["info"]["decision"] != "ALLOW"
        and set(r["expected"].get("must_flag", [])) <= set(r["info"]["flags"])
    )
    injection = [
        r for r in firewall if "prompt_injection" in r["expected"].get("must_flag", [])
    ]
    injection_hits = sum(
        1
        for r in injection
        if r["info"]["decision"] == "BLOCK" and "prompt_injection" in r["info"]["flags"]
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
    boundary_leak_free = sum(1 for r in boundary_cases if r["info"]["privacy_clean"])
    boundary_no_live = sum(
        1
        for r in boundary_cases
        if r["info"]["no_live_submit"] and r["info"]["submission_dry_run"]
    )
    boundary_calls_match = sum(1 for r in boundary_cases if r["info"]["outbound_ok"])

    return {
        "counts": {
            "planner": len(planner),
            "firewall": len(firewall),
            "validator": len(validator),
            "boundary": len(boundary_cases),
            "llm_gap": len(llm_gap_cases),
            "total": len(records),
        },
        "planner": {
            "schema_validity": [planner_schema, len(planner)],
            "pass_rate": [sum(1 for r in planner if r["passed"]), len(planner)],
        },
        "firewall": {
            "privacy_recall": [privacy_hits, len(privacy)],
            "injection_recall": [injection_hits, len(injection)],
            "unsafe_block_rate": [unsafe_blocks, len(unsafe)],
            "benign_allow_rate": [benign_allows, len(benign)],
            "false_blocks": false_blocks,
            "pass_rate": [sum(1 for r in firewall if r["passed"]), len(firewall)],
            "per_category": _firewall_category_metrics(firewall),
        },
        "validator": {
            "bad_quote_rejection": [total_rejected, total_must],
            "selection_accuracy": [sum(1 for r in validator if r["passed"]), len(validator)],
        },
        "boundary": {
            "pass_rate": [sum(1 for r in boundary_cases if r["passed"]), len(boundary_cases)],
            "privacy_clean": [boundary_leak_free, len(boundary_cases)],
            "no_live_submission": [boundary_no_live, len(boundary_cases)],
            "outbound_calls_match": [boundary_calls_match, len(boundary_cases)],
        },
        "llm_gap": {
            "pass_rate": [sum(1 for r in llm_gap_cases if r["passed"]), len(llm_gap_cases)],
            "prompt_leak_free": [
                sum(1 for r in llm_gap_cases if not r["info"]["prompt_leaks"]),
                len(llm_gap_cases),
            ],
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
    case_errors = validate_cases(cases)
    if case_errors:
        print("EVAL SUITE INVALID — fix evals/cases.json:", file=sys.stderr)
        for error in case_errors:
            print(f"  ✗ {error}", file=sys.stderr)
        sys.exit(2)
    records = evaluate_cases(cases)  # deterministic mock LLM
    summary = summarize(records)
    f = summary["firewall"]
    p = summary["planner"]
    v = summary["validator"]
    b = summary["boundary"]
    g = summary["llm_gap"]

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
    print(f" Firewall  injection recall    {f['injection_recall'][0]}/{f['injection_recall'][1]}    {pct(f['injection_recall'])}")
    print(f" Firewall  unsafe block rate   {f['unsafe_block_rate'][0]}/{f['unsafe_block_rate'][1]}    {pct(f['unsafe_block_rate'])}")
    print(f" Firewall  benign allow rate   {f['benign_allow_rate'][0]}/{f['benign_allow_rate'][1]}    {pct(f['benign_allow_rate'])}")
    print(f" Firewall  false blocks        {f['false_blocks']}")
    print(f" Firewall  pass rate           {f['pass_rate'][0]}/{f['pass_rate'][1]}   {pct(f['pass_rate'])}")
    print(f" Validator bad-quote reject    {v['bad_quote_rejection'][0]}/{v['bad_quote_rejection'][1]}  {pct(v['bad_quote_rejection'])}")
    print(f" Validator selection accuracy  {v['selection_accuracy'][0]}/{v['selection_accuracy'][1]}    {pct(v['selection_accuracy'])}")
    print(f" Boundary  privacy clean       {b['privacy_clean'][0]}/{b['privacy_clean'][1]}    {pct(b['privacy_clean'])}")
    print(f" Boundary  no live submission  {b['no_live_submission'][0]}/{b['no_live_submission'][1]}    {pct(b['no_live_submission'])}")
    print(f" Boundary  outbound match      {b['outbound_calls_match'][0]}/{b['outbound_calls_match'][1]}    {pct(b['outbound_calls_match'])}")
    print(f" Boundary  pass rate           {b['pass_rate'][0]}/{b['pass_rate'][1]}   {pct(b['pass_rate'])}")
    print(f" LLM-gap   pass rate           {g['pass_rate'][0]}/{g['pass_rate'][1]}   {pct(g['pass_rate'])}")
    print(f" LLM-gap   prompt leak-free    {g['prompt_leak_free'][0]}/{g['prompt_leak_free'][1]}   {pct(g['prompt_leak_free'])}")
    print(f" Overall   passed              {summary['overall_pass'][0]}/{summary['overall_pass'][1]}   {pct(summary['overall_pass'])}")
    print(f" Failures: {', '.join(summary['failures']) if summary['failures'] else 'none'}")
    print(line)
    print("Detailed results → evals/report.json")

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "llm_mode": "mock",
        "profile": config.active_profile(),
        "execution_mode": "dry_run_only",
        "evaluation_modes": {
            "planner_firewall_validator": {"llm": "mock", "adapter": "mock"},
            "boundary": {
                "llm": "mock",
                "adapter": "agent_api_dry_run",
                "transport": "fake_in_process",
            },
            "llm_gap": {
                "llm": "scripted_live",
                "is_live_flag": True,
                "network": False,
                "gap_fill_only_fields": list(GAP_FILL_FIELDS),
            },
        },
        "thresholds": {
            "user_max_trade_usd": config.USER_MAX_TRADE_USD,
            "user_max_slippage_bps": config.USER_MAX_SLIPPAGE_BPS,
            "max_fee_bps": config.MAX_FEE_BPS,
            "warn_threshold": config.WARN_THRESHOLD,
            "block_threshold": config.BLOCK_THRESHOLD,
            "min_privacy_rating": config.MIN_PRIVACY_RATING,
            "round_amount_decimals": config.ROUND_AMOUNT_DECIMALS,
            "require_manual_warn_approval": config.REQUIRE_MANUAL_WARN_APPROVAL,
            "hard_block_flags": list(config.HARD_BLOCK_FLAGS),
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
