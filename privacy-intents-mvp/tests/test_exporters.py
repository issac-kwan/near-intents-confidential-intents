"""Unit tests for sanitized audit exports (src/exporters.py)."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from src import config, telemetry
from src.agents.firewall import sanitize_intent
from src.exporters import export_audit
from src.pipeline import run_pipeline


class ExportTests(unittest.TestCase):
    def setUp(self):
        config.set_profile("balanced_defi")

    def tearDown(self):
        config.set_profile("balanced_defi")

    def _dirty_result(self):
        return run_pipeline(
            "Swap 123.4567 USDC to BNB. notes: reach me at alice@example.com "
            "or 0x1234567890abcdef1234567890abcdef12345678",
            on_warn=lambda verdict, intent: sanitize_intent(intent)[0],
        )

    def test_markdown_bundle_contains_sections_and_is_redacted(self):
        result = self._dirty_result()
        with tempfile.TemporaryDirectory() as tmp:
            path = export_audit(result, fmt="md", out_dir=tmp)
            content = path.read_text(encoding="utf-8")
            self.assertEqual(telemetry.find_sensitive(content), [])
            self.assertNotIn("alice@example.com", content)
            self.assertNotIn("0x1234567890abcdef1234567890abcdef12345678", content)
            for section in (
                "Privacy Intent Audit Bundle",
                "## 1. User Input",
                "## 2. Planner",
                "## 3. Firewall",
                "Diff (original",
                "## 4. Validator",
                "Submission Receipt",
            ):
                self.assertIn(section, content)
            self.assertIn("123.46(redacted)", content)

    def test_json_bundle_is_valid_and_redacted(self):
        result = self._dirty_result()
        with tempfile.TemporaryDirectory() as tmp:
            path = export_audit(result, fmt="json", out_dir=tmp)
            content = path.read_text(encoding="utf-8")
            bundle = json.loads(content)
            self.assertEqual(telemetry.find_sensitive(content), [])
            self.assertEqual(bundle["profile"], "balanced_defi")
            self.assertEqual(bundle["final_status"], result.final_status)
            self.assertIn("planner", bundle)
            self.assertIn("firewall", bundle)
            self.assertIn("diff", bundle)
            self.assertIsNotNone(bundle["validator"])
            self.assertIsNotNone(bundle["submission"])

    def test_exports_in_same_second_get_unique_paths(self):
        result = run_pipeline("Swap 100 USDC to BNB privately")
        with tempfile.TemporaryDirectory() as tmp:
            first = export_audit(result, fmt="md", out_dir=tmp)
            second = export_audit(result, fmt="md", out_dir=tmp)
            third = export_audit(result, fmt="json", out_dir=tmp)
            self.assertEqual(len({first, second, third}), 3)
            self.assertTrue(first.exists() and second.exists() and third.exists())

    def test_markdown_escapes_pipes_and_newlines_in_cells(self):
        result = run_pipeline(
            {
                "from_token": "USDC",
                "to_token": "BNB",
                "amount": "123.4567",
                "notes": "line1 | line2\nline3",
            },
            on_warn=lambda verdict, intent: sanitize_intent(intent)[0],
        )
        with tempfile.TemporaryDirectory() as tmp:
            content = export_audit(result, fmt="md", out_dir=tmp).read_text(encoding="utf-8")
            self.assertIn("| notes | line1 \\| line2 line3 | line1 \\| line2 line3 | no |", content)

    def test_bad_format_is_rejected(self):
        result = run_pipeline("Swap 100 USDC to BNB privately")
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                export_audit(result, fmt="pdf", out_dir=tmp)


if __name__ == "__main__":
    unittest.main()
