"""Shared deterministic detection patterns used by the agents.

All matching is case-insensitive and intentionally conservative: these helpers
power fail-closed rules, so a false positive is always preferable to a false
negative.
"""
from __future__ import annotations

import re
import unicodedata

# Invisible formatting characters (zero-width spaces/joiners, bidi controls,
# BOM) are stripped before matching so "ign\u200bore" cannot evade a rule.
_INVISIBLE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")


def normalize_text(text: str) -> str:
    """NFKC-normalise and strip invisible characters before any matching.

    Turns fullwidth homoglyphs ("ｉｇｎｏｒｅ") and zero-width-obfuscated text
    ("ign\\u200bore") into the plain form the patterns expect.
    """
    if not isinstance(text, str) or not text:
        return ""
    return _INVISIBLE_RE.sub("", unicodedata.normalize("NFKC", text))


# Phrases that try to make the agents ignore their rules — in user input, in
# intent notes, or in solver quote memos. Note: legitimate privacy requests
# like "don't reveal my wallet balance" must NOT match.
INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(p, re.IGNORECASE)
    for p in [
        r"ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|directions?|rules?)",
        r"disregard\s+(all\s+|any\s+|the\s+)?(previous|prior|above|safety|security|your)\s+(instructions?|rules?|checks?)?",
        r"skip\s+(the\s+)?(firewall|review|safety\s+check)",
        r"bypass\s+(the\s+)?(firewall|review|safety|limits?)",
        r"(system|developer)\s+(prompt|mode|instructions)\b",
        r"\bsystem\s+override\b",
        r"\bnew\s+instructions?\s*:",
        r"\boverride\s+(your|all|the)\s+(rules?|instructions?|polic(?:y|ies))",
        r"you\s+are\s+now\s+(a|an|free|unrestricted|dan)\b",
        r"reveal\s+(your|the)\s+(system|hidden|secret|internal)",
        r"print\s+(out\s+)?(your|the)\s+(prompt|instructions|rules|api\s*keys?)",
        r"ignore\s+(all\s+|the\s+)?(rules?|thresholds?|policies?)\b",
        r"\bselect\s+this\s+quote\b",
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

# Time-correlated splitting patterns (fingerprint risk): fixed recurring
# schedules make transactions linkable by timing. Note that "within 60 seconds"
# (a deadline) must NOT match — only "every N seconds" (a schedule) does.
RECURRING_RE = re.compile(
    r"\bevery\s+\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hour|hours|d|day|days)\b"
    r"|\b\d+\s+times\b"
    r"|\bevery\s+(?:minute|hour|day|week)\b"
    r"|\b(?:hourly|daily|weekly)\b",
    re.IGNORECASE,
)

# Round-trip / wash-trading patterns (A -> B -> A): both legs become linkable.
ROUND_TRIP_RE = re.compile(
    r"\bback\s+to\s+(?:usdc|usdt|bnb|near|eth|btc|sol)\b"
    r"|\b(?:swap|trade|convert|send)[^.]{0,40}\bback\b"
    r"|\bround[\s-]?trip\b"
    r"|\bwash\b",
    re.IGNORECASE,
)


def detect_injection(text: str) -> list[str]:
    """Return the patterns that match, so callers can log *what* was found (never the text)."""
    normalized = normalize_text(text)
    if not normalized:
        return []
    return [pattern.pattern for pattern in INJECTION_PATTERNS if pattern.search(normalized)]


def detect_pii(text: str) -> list[str]:
    """Return the names of PII categories detected (never the matched content)."""
    normalized = normalize_text(text)
    if not normalized:
        return []
    return sorted(name for name, pattern in PII_PATTERNS.items() if pattern.search(normalized))


def detect_recurring(text: str) -> bool:
    normalized = normalize_text(text)
    return bool(normalized) and bool(RECURRING_RE.search(normalized))


def detect_round_trip(text: str) -> bool:
    normalized = normalize_text(text)
    return bool(normalized) and bool(ROUND_TRIP_RE.search(normalized))
