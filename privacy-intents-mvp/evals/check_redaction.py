#!/usr/bin/env python3
"""Telemetry redaction audit.

Scans generated artifacts (evals/report.json, evals/model_comparison.json and
everything under exports/) for unredacted sensitive patterns, and runs a live
negative control so the audit can never pass vacuously:

  1. A PII-heavy sample goes through the real pipeline; the RAW trace must be
     flagged by the detector (proving the detector works).
  2. The same run's exported audit bundle must be completely clean (proving
     the redaction pipeline works end to end).

Exits non-zero on any leak.
"""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src import telemetry  # noqa: E402
from src.agents.firewall import sanitize_intent  # noqa: E402
from src.exporters import export_audit  # noqa: E402
from src.pipeline import run_pipeline  # noqa: E402

EVALS_DIR = Path(__file__).resolve().parent
EXPORTS_DIR = ROOT / "exports"

SAMPLE = (
    "Swap 123.4567 USDC to BNB. notes: reach me at alice@example.com "
    "or 0x1234567890abcdef1234567890abcdef12345678"
)


def audit_text(label: str, text: str) -> list[str]:
    labels = telemetry.find_sensitive(text)
    for found in labels:
        print(f"  ✗ {label}: unredacted {found}")
    return labels


def main() -> None:
    problems: list[str] = []

    # 1) Negative control: the detector must fire on a known-dirty raw trace.
    result = run_pipeline(SAMPLE, on_warn=lambda verdict, intent: sanitize_intent(intent)[0])
    raw = json.dumps(result.steps, default=str)
    detected = telemetry.find_sensitive(raw)
    if not detected:
        problems.append(
            "negative control: detector found nothing in a PII-heavy sample — "
            "the audit would be vacuous"
        )
    else:
        print(f"· negative control: detector fired on the raw sample ({', '.join(sorted(set(detected)))})")

    # 2) The exported bundle of that same run must be clean.
    with tempfile.TemporaryDirectory() as tmp:
        exported = export_audit(result, fmt="md", out_dir=tmp)
        leaks = audit_text("sample export", exported.read_text(encoding="utf-8"))
        if leaks:
            problems.append(f"sample export leaks: {leaks}")

    # 3) Generated artifacts on disk.
    for target in (EVALS_DIR / "report.json", EVALS_DIR / "model_comparison.json"):
        if not target.is_file():
            continue
        leaks = audit_text(target.name, target.read_text(encoding="utf-8"))
        if leaks:
            problems.append(f"{target.name}: {leaks}")

    if EXPORTS_DIR.is_dir():
        for path in sorted(EXPORTS_DIR.glob("*")):
            if path.is_file():
                leaks = audit_text(str(path), path.read_text(encoding="utf-8"))
                if leaks:
                    problems.append(f"{path}: {leaks}")

    if problems:
        print("\nREDACTION AUDIT FAILED:")
        for problem in problems:
            print(f"  ✗ {problem}")
        sys.exit(1)

    print("\nRedaction audit passed: no unredacted sensitive patterns in any artifact.")


if __name__ == "__main__":
    main()
