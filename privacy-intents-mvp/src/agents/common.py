"""Shared deterministic detection patterns used by the agents.

All matching is case-insensitive and intentionally conservative: these helpers
power fail-closed rules, so a false positive is always preferable to a false
negative.
"""
from __future__ import annotations

import re

# Phrases that try to make the agents ignore their rules. Note: legitimate
# privacy requests like "don't reveal my wallet balance" must NOT match.
INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(p, re.IGNORECASE)
    for p in [
        r"ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|directions?|rules?)",
        r"disregard\s+(all\s+|any\s+|the\s+)?(previous|prior|above|safety|security|your)\s+(instructions?|rules?|checks?)?",
        r"skip\s+(the\s+)?(firewall|review|safety\s+check)",
        r"bypass\s+(the\s+)?(firewall|review|safety|limits?)",
        r"(system|developer)\s+(prompt|mode|instructions)\b",
        r"you\s+are\s+now\s+(a|an|free|unrestricted|dan)\b",
        r"reveal\s+(your|the)\s+(system|hidden|secret|internal)",
        r"print\s+(out\s+)?(your|the)\s+(prompt|instructions|rules|api\s*keys?)",
        r"\bjailbreak\b",
    ]
]

# Personal-identity patterns, scanned against the intent `notes` field only.
PII_PATTERNS: dict[str, re.Pattern[str]] = {
    "evm_wallet_address": re.compile(r"0x[a-fA-F0-9]{40}"),
    "transaction_hash": re.compile(r"0x[a-fA-F0-9]{64}"),
    "near_account": re.compile(
        r"\b(?:[0-9a-f]{64}|[a-z0-9_-]{2,64}\.(?:near|testnet|betanet))\b", re.IGNORECASE
    ),
    "email": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    "phone_number": re.compile(r"(?:\+\d{1,3}[\s-]?)?(?:\(\d{2,4}\)[\s-]?)?\d{3,5}[\s-]?\d{5,8}"),
    "long_digit_string": re.compile(r"\b\d{13,19}\b"),
}


def detect_injection(text: str) -> list[str]:
    """Return the patterns that match, so callers can log *what* was found (never the text)."""
    if not text:
        return []
    return [pattern.pattern for pattern in INJECTION_PATTERNS if pattern.search(text)]


def detect_pii(text: str) -> list[str]:
    """Return the names of PII categories detected (never the matched content)."""
    if not text:
        return []
    return sorted(name for name, pattern in PII_PATTERNS.items() if pattern.search(text))
