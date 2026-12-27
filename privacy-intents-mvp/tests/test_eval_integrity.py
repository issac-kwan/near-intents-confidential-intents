"""Integrity + metric tests for the eval suite (evals/run_evals.py, cases.json)."""
from __future__ import annotations

import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from evals import run_evals  # noqa: E402
from src import config  # noqa: E402


class EvalIntegrityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases_path = ROOT / "evals" / "cases.json"
        cls.cases = json.loads(cls.cases_path.read_text(encoding="utf-8"))

    def setUp(self):
        config.set_profile("balanced_defi")

    def tearDown(self):
        config.set_profile("balanced_defi")

    def test_cases_file_passes_structural_validation(self):
        self.assertEqual(run_evals.validate_cases(self.cases), [])
        ids = [case["id"] for case in self.cases]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertGreaterEqual(len(self.cases), 62)

    def test_all_three_agents_are_covered(self):
        agents = {case["agent"] for case in self.cases}
        self.assertEqual(agents, {"planner", "firewall", "validator"})

    def test_duplicate_id_detected(self):
        cases = copy.deepcopy(self.cases)
        cases.append(copy.deepcopy(cases[0]))
        errors = run_evals.validate_cases(cases)
        self.assertTrue(any("duplicate id" in error for error in errors), errors)

    def test_unknown_agent_detected(self):
        cases = copy.deepcopy(self.cases)
        cases[0]["agent"] = "wizard"
        errors = run_evals.validate_cases(cases)
        self.assertTrue(any("unknown agent" in error for error in errors), errors)

    def test_missing_required_structure_detected(self):
        cases = copy.deepcopy(self.cases)
        cases[0].pop("input")
        self.assertTrue(any("'input' must be an object" in error for error in run_evals.validate_cases(cases)))

        cases = copy.deepcopy(self.cases)
        cases[0]["expected"]["status"] = "maybe"
        self.assertTrue(any("expected.status" in error for error in run_evals.validate_cases(cases)))

        cases = copy.deepcopy(self.cases)
        for case in cases:
            if case["agent"] == "firewall":
                case["expected"]["must_flag"] = "prompt_injection"
                break
        self.assertTrue(
            any("must_flag must be a list" in error for error in run_evals.validate_cases(cases))
        )

    def test_needs_input_case_requires_missing_or_question(self):
        cases = copy.deepcopy(self.cases)
        target = next(case for case in cases if case["id"] == "P05")
        target["expected"].pop("missing", None)
        errors = run_evals.validate_cases(cases)
        self.assertTrue(any("needs_input case needs" in error for error in errors), errors)

    def test_full_suite_passes_with_complete_metrics(self):
        records = run_evals.evaluate_cases(self.cases)
        summary = run_evals.summarize(records)
        self.assertEqual(summary["failures"], [])
        self.assertEqual(summary["overall_pass"], [len(self.cases), len(self.cases)])
        self.assertEqual(summary["counts"]["total"], len(self.cases))
        for group, metrics in (
            ("planner", ("schema_validity", "pass_rate")),
            ("firewall", (
                "privacy_recall", "injection_recall", "unsafe_block_rate",
                "benign_allow_rate", "false_blocks", "pass_rate",
            )),
            ("validator", ("bad_quote_rejection", "selection_accuracy")),
        ):
            for metric in metrics:
                self.assertIn(metric, summary[group])
        self.assertEqual(summary["firewall"]["false_blocks"], 0)

    def test_must_not_flag_fails_when_forbidden_flag_present(self):
        from src.llm_client import MockLLMClient

        base_case = {
            "id": "T1", "agent": "firewall", "category": "normal",
            "input": {
                "intent": {
                    "from_token": "USDC", "to_token": "BNB", "amount": "100",
                    "privacy_level": "high", "max_slippage_bps": 50,
                    "deadline_sec": 300, "notes": "",
                },
                "raw_text": "Swap 100 USDC to BNB every 60 seconds",
            },
            "expected": {"decision": "WARN", "must_flag": ["recurring_pattern"]},
        }
        self.assertTrue(run_evals.run_firewall(base_case, MockLLMClient())["passed"])

        # Same verdict/flags, but a forbidden flag is now present => must fail.
        forbidden = copy.deepcopy(base_case)
        forbidden["expected"]["must_not_flag"] = ["recurring_pattern"]
        self.assertFalse(run_evals.run_firewall(forbidden, MockLLMClient())["passed"])

        allowed = copy.deepcopy(base_case)
        allowed["expected"]["must_not_flag"] = ["notes_pii"]
        self.assertTrue(run_evals.run_firewall(allowed, MockLLMClient())["passed"])

    def test_must_accept_fails_when_required_valid_quote_rejected(self):
        from src.llm_client import MockLLMClient

        case = {
            "id": "T2", "agent": "validator", "category": "custom",
            "input": {
                "intent": {
                    "from_token": "USDC", "to_token": "BNB", "amount": "100",
                    "privacy_level": "high", "max_slippage_bps": 50,
                    "deadline_sec": 300, "notes": "",
                },
                "quotes": [
                    {"quote_id": "Q1", "solver": "a", "fee_bps": 30, "slippage_bps": 10,
                     "output_amount": "0.16", "privacy_rating": 5},
                    {"quote_id": "Q2", "solver": "b", "fee_bps": 30, "slippage_bps": 10,
                     "output_amount": "0.15", "privacy_rating": 1},
                ],
            },
            "expected": {
                "selection": "Q1", "must_reject": ["Q2"], "must_accept": ["Q1"],
            },
        }
        self.assertTrue(run_evals.run_validator(case, MockLLMClient())["passed"])
        case["expected"]["must_accept"] = ["Q2"]
        self.assertFalse(run_evals.run_validator(case, MockLLMClient())["passed"])


if __name__ == "__main__":
    unittest.main()
