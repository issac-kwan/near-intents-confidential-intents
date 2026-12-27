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

SECRETS_SAMPLE = "\n".join(
    [
        "openai sk-proj-abcdefghijklmnopqrstuvwxyz123456",
        "github ghp_abcdefghijklmnopqrstuvwxyz123456",
        "grant ngt_abcdefghijklmnopqrstuvwxyz123456",
        "near ed25519:" + "A" * 44,
        "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
        "api_key=abcdefghijklmnopqrstuvwxyz123456",
        "tx 0x" + "ab" * 32,
        "wallet 0x" + "cd" * 20,
        "account alice.near",
        "email bob@example.org",
        "phone +1 4155552671",
        "card 4111111111111111",
        "amount 987.654321",
    ]
)
EXPECTED_SECRET_LABELS = {
    "secret_key",
    "github_token",
    "grant_token",
    "near_private_key",
    "bearer_token",
    "credential_assignment",
    "transaction_hash",
    "evm_wallet_address",
    "near_account",
    "email",
    "phone_number",
    "long_digit_string",
    "identifying_amount",
}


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

    # 1b) Secrets/pattern negative control: every category must be detected
    # raw and fully masked by redact_text().
    raw_labels = set(telemetry.find_sensitive(SECRETS_SAMPLE))
    missing = sorted(EXPECTED_SECRET_LABELS - raw_labels)
    if missing:
        problems.append(f"secrets negative control: detector missed {', '.join(missing)}")
    else:
        print(f"· secrets negative control: detector fired on all {len(EXPECTED_SECRET_LABELS)} categories")
    residual = telemetry.find_sensitive(telemetry.redact_text(SECRETS_SAMPLE))
    if residual:
        problems.append(f"secrets negative control: redaction left {', '.join(sorted(set(residual)))} behind")
    else:
        print("· secrets negative control: redact_text() removed every category")

    # 2) The exported bundle of that same run must be clean.
    with tempfile.TemporaryDirectory() as tmp:
        exported = export_audit(result, fmt="md", out_dir=tmp)
        leaks = audit_text("sample export", exported.read_text(encoding="utf-8"))
        if leaks:
            problems.append(f"sample export leaks: {leaks}")

    # 3) Generated artifacts on disk.
    for target in (
        EVALS_DIR / "report.json",
        EVALS_DIR / "model_comparison.json",
        EVALS_DIR / "baseline.json",
    ):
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
