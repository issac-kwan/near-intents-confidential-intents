"""Centralized redaction for everything this project writes out.

All terminal logs, traces, exported audit bundles and saved JSON reports pass
through `redact()` / `redact_text()` so that PII, wallet addresses, secrets and
exact identifying amounts never leave the process unmasked. `find_sensitive()`
is the detector used by evals/check_redaction.py to audit the artifacts.

Order matters: longer / more specific patterns (secrets, hashes, addresses)
are replaced before looser ones (digit runs, amounts). Amount redaction rounds
to 2 decimal places and marks the rest as redacted, while the lookbehind /
lookahead keep ISO-8601 timestamps (":20.123456+00:00") untouched.
"""
from __future__ import annotations

import re
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

_REDACTIONS: list[tuple[str, re.Pattern[str], str]] = [
    ("secret_key", re.compile(r"\b(?:sk|rk)-[A-Za-z0-9_-]{16,}\b"), "[secret_redacted]"),
    ("github_token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}\b"), "[secret_redacted]"),
    ("grant_token", re.compile(r"\bngt_[A-Za-z0-9_-]{16,}\b"), "[secret_redacted]"),
    ("near_private_key", re.compile(r"\bed25519:[1-9A-HJ-NP-Za-km-z]{40,}\b"), "[secret_redacted]"),
    ("bearer_token", re.compile(r"\bbearer\s+[A-Za-z0-9._-]{16,}", re.IGNORECASE), "[secret_redacted]"),
    (
        "credential_assignment",
        re.compile(
            r"\b(?:api[_-]?key|secret(?:[_-]?key)?|password|passwd|pwd|private[_-]?key|"
            r"(?:access|grant|refresh|auth|id|session)?[_-]?token|authorization)\b"
            r"['\"]?\s*[:=]\s*['\"]?[A-Za-z0-9+/_\-.]{16,}",
            re.IGNORECASE,
        ),
        "[secret_redacted]",
    ),
    ("transaction_hash", re.compile(r"\b0x[a-fA-F0-9]{64}\b"), "0x[tx_redacted]"),
    ("evm_wallet_address", re.compile(r"\b0x[a-fA-F0-9]{40}\b"), "0x[address_redacted]"),
    (
        "near_account",
        re.compile(
            r"\b(?:[0-9a-f]{64}|[a-z0-9_-]{2,64}\.(?:near|testnet|betanet))\b", re.IGNORECASE
        ),
        "[near_account_redacted]",
    ),
    ("email", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "[email_redacted]"),
    (
        "phone_number",
        re.compile(r"\b(?:\+\d{1,3}[\s-]?)?(?:\(\d{2,4}\)[\s-]?)?\d{3,5}[\s-]?\d{5,8}\b"),
        "[phone_redacted]",
    ),
    ("long_digit_string", re.compile(r"\b\d{13,19}\b"), "[digits_redacted]"),
]

# Exact identifying amounts: numbers with more than 2 decimal places.
_AMOUNT_RE = re.compile(r"(?<![\d:.])(\d+\.\d{3,})(?!\d)")


def _round_amount(match: re.Match[str]) -> str:
    try:
        rounded = Decimal(match.group(1)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        return f"{rounded}(redacted)"
    except Exception:
        return "[amount_redacted]"


def redact_text(text: str) -> str:
    """Mask all sensitive patterns in a single string."""
    if not text:
        return text
    for _label, pattern, replacement in _REDACTIONS:
        text = pattern.sub(replacement, text)
    return _AMOUNT_RE.sub(_round_amount, text)


def redact(value: Any) -> Any:
    """Recursively redact strings inside dicts/lists/tuples (returns a new structure)."""
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact(item) for item in value]
    return value


def find_sensitive(text: str) -> list[str]:
    """Labels of sensitive patterns present in `text` (used by the redaction audit)."""
    if not text:
        return []
    found: list[str] = []
    for label, pattern, _replacement in _REDACTIONS:
        if pattern.search(text):
            found.append(label)
    if _AMOUNT_RE.search(text):
        found.append("identifying_amount")
    return found
