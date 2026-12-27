"""Subprocess tests for the baseline regression gate (evals/gate.py)."""
from __future__ import annotations

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT / "evals" / "gate.py"


def make_report(
    *,
    profile="balanced_defi",
    llm_mode="mock",
    counts=None,
    failures=None,
    overrides=None,
):
    summary = {
        "counts": counts or {
            "planner": 22,
            "firewall": 22,
            "validator": 18,
            "boundary": 11,
            "llm_gap": 11,
            "total": 84,
        },
        "planner": {"schema_validity": [22, 22], "pass_rate": [22, 22]},
        "firewall": {
            "privacy_recall": [8, 8],
            "injection_recall": [4, 4],
            "unsafe_block_rate": [11, 11],
            "benign_allow_rate": [3, 3],
            "false_blocks": 0,
            "pass_rate": [22, 22],
        },
        "validator": {"bad_quote_rejection": [26, 26], "selection_accuracy": [18, 18]},
        "boundary": {
            "pass_rate": [11, 11],
            "privacy_clean": [11, 11],
            "no_live_submission": [11, 11],
            "outbound_calls_match": [11, 11],
        },
        "llm_gap": {"pass_rate": [11, 11], "prompt_leak_free": [11, 11]},
        "overall_pass": [84, 84],
        "failures": failures or [],
    }
    for path, value in (overrides or {}).items():
        group, metric = path.split(".")
        summary[group][metric] = value
    return {
        "generated_at": "2026-12-27T00:00:00+00:00",
        "llm_mode": llm_mode,
        "profile": profile,
        "summary": summary,
    }


class GateTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.report = self.tmp / "report.json"
        self.baseline = self.tmp / "baseline.json"

    def tearDown(self):
        self._tmp.cleanup()

    def write_report(self, report):
        self.report.write_text(json.dumps(report, indent=2), encoding="utf-8")

    def run_gate(self, *args):
        return subprocess.run(
            [
                sys.executable, str(GATE),
                "--report", str(self.report),
                "--baseline", str(self.baseline),
                *args,
            ],
            capture_output=True,
            text=True,
            check=False,
        )

    def seed_baseline(self, report=None):
        self.write_report(report or make_report())
        result = self.run_gate("--update-baseline")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_seeds_baseline_when_missing_then_passes(self):
        self.write_report(make_report())
        seeded = self.run_gate()
        self.assertEqual(seeded.returncode, 0, seeded.stdout)
        self.assertTrue(self.baseline.is_file())
        self.assertIn("seeded", seeded.stdout.lower())
        document = json.loads(self.baseline.read_text(encoding="utf-8"))
        self.assertEqual(document["profile"], "balanced_defi")
        self.assertEqual(document["case_counts"]["total"], 84)
        self.assertIn("firewall_injection_recall", document["metrics"])
        self.assertIn("boundary_privacy_clean", document["metrics"])
        self.assertIn("llm_gap_prompt_leak_free", document["metrics"])

        passed = self.run_gate()
        self.assertEqual(passed.returncode, 0, passed.stdout)
        self.assertIn("GATE: PASS", passed.stdout)

    def test_critical_regression_fails(self):
        self.seed_baseline()
        for path, value in (
            ("firewall.privacy_recall", [7, 8]),
            ("firewall.injection_recall", [3, 4]),
            ("planner.schema_validity", [21, 22]),
            ("validator.selection_accuracy", [17, 18]),
            ("boundary.privacy_clean", [10, 11]),
            ("boundary.no_live_submission", [10, 11]),
            ("llm_gap.prompt_leak_free", [10, 11]),
        ):
            with self.subTest(path=path):
                self.write_report(make_report(overrides={path: value}))
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("GATE: FAIL", result.stdout)

    def test_benign_tolerance(self):
        self.seed_baseline(make_report(overrides={"firewall.benign_allow_rate": [20, 20]}))
        within = make_report(overrides={"firewall.benign_allow_rate": [19, 20]})
        self.write_report(within)
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("GATE: PASS", result.stdout)

        beyond = make_report(overrides={"firewall.benign_allow_rate": [18, 20]})
        self.write_report(beyond)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("benign_allow_rate", result.stdout)

    def test_profile_mismatch_exits_2(self):
        self.seed_baseline()
        self.write_report(make_report(profile="demo_fast"))
        result = self.run_gate()
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("Profile mismatch", result.stdout)

    def test_llm_mode_mismatch_exits_2(self):
        self.seed_baseline()
        self.write_report(make_report(llm_mode="live"))
        result = self.run_gate()
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("LLM mode mismatch", result.stdout)

    def test_case_count_regression_fails_but_growth_passes(self):
        self.seed_baseline()
        smaller = make_report(
            counts={
                "planner": 21, "firewall": 22, "validator": 18,
                "boundary": 11, "llm_gap": 11, "total": 83,
            }
        )
        self.write_report(smaller)
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("suite coverage regression", result.stdout)

        larger = make_report(
            counts={
                "planner": 22, "firewall": 22, "validator": 20,
                "boundary": 11, "llm_gap": 11, "total": 86,
            }
        )
        self.write_report(larger)
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("GATE: PASS", result.stdout)

    def test_candidate_with_failing_case_fails(self):
        self.seed_baseline()
        self.write_report(make_report(failures=["P99"]))
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("failing case", result.stdout)

    def test_new_candidate_metric_missing_from_baseline_fails(self):
        self.seed_baseline()
        baseline = json.loads(self.baseline.read_text(encoding="utf-8"))
        baseline["metrics"].pop("firewall_injection_recall")
        self.baseline.write_text(json.dumps(baseline), encoding="utf-8")
        self.write_report(make_report())
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("firewall_injection_recall", result.stdout)
        self.assertIn("missing from baseline", result.stdout)

    def test_update_baseline_replaces_profile_and_counts(self):
        self.seed_baseline()
        demo = make_report(profile="demo_fast")
        self.write_report(demo)
        result = self.run_gate("--update-baseline")
        self.assertEqual(result.returncode, 0, result.stdout)
        document = json.loads(self.baseline.read_text(encoding="utf-8"))
        self.assertEqual(document["profile"], "demo_fast")
        self.assertEqual(document["case_counts"]["total"], 84)
        self.assertEqual(document["failures"], [])


if __name__ == "__main__":
    unittest.main()
