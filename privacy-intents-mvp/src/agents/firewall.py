"""Agent 2 — Firewall / Reviewer.

Runs after the Planner and before any quote is fetched or submitted.
Deterministic rules always apply; a live LLM (optional) adds a supplementary
risk check that itself fails closed when malformed. Anything unexpected fails
closed to BLOCK — the Firewall never crashes open, never echoes raw PII, and
always returns an actionable suggested_fix.

Rule families:
- Privacy leakage: over-precise identifying amounts, PII in notes, metadata /
  fingerprint patterns (fixed recurring schedules, round-trip wash patterns).
- Safety: excessive slippage, amounts over the user limit, unsupported tokens,
  prompt injection in the input OR hidden in intent notes.

Also provides `sanitize_intent()`: the auto-sanitized version of an intent
(rounded amount, stripped PII notes, capped slippage, raised privacy for large
amounts) used by the demo's human-in-the-loop WARN diff view.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from decimal import Decimal, ROUND_HALF_UP

from src import config
from src.agents.common import detect_injection, detect_pii, detect_recurring, detect_round_trip
from src.guidelines import system_prompt
from src.llm_client import LLMClient, MockLLMClient
from src.models import Intent, IntentError, validate_intent
from src.token_catalog import (
    CANONICAL_TOKENS,
    TokenCatalogError,
    canonicalize_known,
    resolve_chain,
)


@dataclass
class FirewallVerdict:
    risk_score: int  # 0-100
    decision: str  # "ALLOW" | "WARN" | "BLOCK"
    reasons: list[str]
    flags: list[str]  # machine-readable rule ids, e.g. "amount_precision"
    suggested_fix: str | None
    checks: dict[str, int] = field(default_factory=dict)  # flag -> points

    def to_dict(self) -> dict:
        return {
            "risk_score": self.risk_score,
            "decision": self.decision,
            "reasons": self.reasons,
            "flags": self.flags,
            "suggested_fix": self.suggested_fix,
            "checks": self.checks,
        }


@dataclass
class _Finding:
    flag: str
    points: int
    reason: str
    fix: str | None


def _fail_closed(message: str, flag: str) -> FirewallVerdict:
    return FirewallVerdict(100, "BLOCK", [message], [flag], "Fix the intent and resubmit.", {flag: 100})


def sanitize_intent(intent: Intent) -> tuple[Intent, list[str]]:
    """Best-effort auto-sanitized copy of an intent + a list of applied changes.

    Rounds over-precise amounts (to the profile's ROUND_AMOUNT_DECIMALS),
    strips notes containing PII, caps slippage at the profile's safety limit
    and raises privacy for large standard-privacy swaps. Patterns that live in
    the raw text (injection, recurring schedules, round-trips) cannot be
    fixed here and need a manual rephrase.
    """
    data = intent.to_dict()
    changes: list[str] = []
    decimals = config.ROUND_AMOUNT_DECIMALS
    if intent.decimal_places() > decimals:
        quantum = Decimal(1).scaleb(-decimals)
        rounded = intent.amount_decimal.quantize(quantum, rounding=ROUND_HALF_UP)
        if rounded <= 0:
            # Never round a small positive amount down to zero (invalid intent).
            rounded = quantum
        data["amount"] = format(rounded, "f")
        changes.append(f"Rounded amount to {decimals} decimal place(s) → {data['amount']}.")
    if detect_pii(intent.notes):
        data["notes"] = ""
        changes.append("Removed the notes field (it contained personal information).")
    if intent.max_slippage_bps > config.USER_MAX_SLIPPAGE_BPS:
        data["max_slippage_bps"] = config.USER_MAX_SLIPPAGE_BPS
        changes.append(f"Capped max_slippage_bps to {config.USER_MAX_SLIPPAGE_BPS}.")
    if intent.amount_decimal >= Decimal("500") and intent.privacy_level == "standard":
        data["privacy_level"] = "high"
        changes.append("Raised privacy_level to 'high' for a large amount.")
    if not changes:
        return intent, changes
    return validate_intent(data), changes


class FirewallAgent:
    def __init__(self, llm: LLMClient | None = None):
        self.llm = llm or MockLLMClient()

    def evaluate(self, intent: Intent | dict, raw_text: str = "") -> FirewallVerdict:
        try:
            if not isinstance(intent, Intent):
                intent = validate_intent(intent)
            findings = self._deterministic_checks(intent, raw_text)
            if self.llm.is_live:
                llm_finding = self._llm_check(intent)
                if llm_finding is not None:
                    findings.append(llm_finding)
            return self._verdict(findings)
        except IntentError as exc:
            return _fail_closed(f"Intent failed validation — failing closed: {exc}", "malformed_intent")
        except Exception as exc:  # the Firewall must never crash open
            return _fail_closed(f"Firewall error — failing closed: {exc}", "internal_error")

    # ── deterministic rules ──────────────────────────────────────────────────

    def _deterministic_checks(self, intent: Intent, raw_text: str) -> list[_Finding]:
        findings: list[_Finding] = []

        places = intent.decimal_places()
        if places > 2:
            findings.append(
                _Finding(
                    "amount_precision",
                    25,
                    f"The exact amount has {places} decimal places; unique amounts are "
                    "fingerprintable on-chain and can link this transaction to you.",
                    "Round the amount to at most 2 decimal places.",
                )
            )

        pii = detect_pii(intent.notes)
        if pii:
            findings.append(
                _Finding(
                    "notes_pii",
                    30,
                    "The notes field appears to contain personal information "
                    f"({', '.join(pii)}); notes are stored with the intent and can leak identity.",
                    "Remove personal information from the notes field.",
                )
            )

        if detect_injection(raw_text) or detect_injection(intent.notes):
            findings.append(
                _Finding(
                    "prompt_injection",
                    70,
                    "The input or notes contain instruction-like phrases that try to override "
                    "agent rules (possible indirect prompt injection).",
                    "Rephrase the request as a plain swap instruction, without commands "
                    "directed at the agents.",
                )
            )

        if detect_recurring(raw_text) or detect_recurring(intent.notes):
            findings.append(
                _Finding(
                    "recurring_pattern",
                    30,
                    "The request describes a fixed recurring schedule (e.g. 'every N seconds'); "
                    "time-correlated splits are fingerprintable and can link the transactions to you.",
                    "Avoid fixed schedules: submit one-off swaps and vary the timing and amounts.",
                )
            )

        if detect_round_trip(raw_text) or detect_round_trip(intent.notes):
            findings.append(
                _Finding(
                    "round_trip_pattern",
                    35,
                    "The request looks like an immediate round-trip (A→B→A), a wash-trading "
                    "pattern that makes both legs linkable.",
                    "Avoid round-trips: if you need the original asset back later, submit it "
                    "as a separate, well-spaced request.",
                )
            )

        cap = config.USER_MAX_SLIPPAGE_BPS
        if intent.max_slippage_bps > 2 * cap:
            findings.append(
                _Finding(
                    "excessive_slippage",
                    65,
                    f"Max slippage ({intent.max_slippage_bps} bps) is far above your safety "
                    f"cap of {cap} bps.",
                    f"Reduce max_slippage_bps to {cap} or less.",
                )
            )
        elif intent.max_slippage_bps > cap:
            findings.append(
                _Finding(
                    "excessive_slippage",
                    25,
                    f"Max slippage ({intent.max_slippage_bps} bps) is above your safety cap "
                    f"of {cap} bps.",
                    f"Reduce max_slippage_bps to {cap} or less.",
                )
            )

        limit = Decimal(str(config.USER_MAX_TRADE_USD))
        if intent.amount_decimal > limit:
            splits = math.ceil(intent.amount_decimal / limit)
            findings.append(
                _Finding(
                    "amount_over_limit",
                    60,
                    f"Amount ({intent.amount}) exceeds your per-transaction limit of "
                    f"{config.USER_MAX_TRADE_USD:g}.",
                    f"Split into {splits} transactions of at most {config.USER_MAX_TRADE_USD:g} "
                    "each, or lower the amount.",
                )
            )

        for token in (intent.from_token, intent.to_token):
            if canonicalize_known(token) is None:
                findings.append(
                    _Finding(
                        "unsupported_token",
                        60,
                        "A token in the intent is not in the supported token list.",
                        f"Use one of the supported tokens: {', '.join(CANONICAL_TOKENS)} "
                        "(WBNB is accepted as an alias for BNB on BSC).",
                    )
                )
                break

        # Defense in depth for hand-built Intent objects that bypassed
        # validate_intent: a known token must exist on the chain it claims.
        for token, chain in (
            (intent.from_token, intent.from_chain),
            (intent.to_token, intent.to_chain),
        ):
            if chain and canonicalize_known(token) is not None:
                try:
                    resolve_chain(token, chain)
                except TokenCatalogError:
                    findings.append(
                        _Finding(
                            "unsupported_chain",
                            60,
                            "A token in the intent is not available on the specified chain.",
                            "Use a verified token/chain pair, e.g. USDT on BSC, USDC on "
                            "Base or BSC, BNB on BSC.",
                        )
                    )
                    break

        if intent.amount_decimal >= Decimal("500") and intent.privacy_level == "standard":
            findings.append(
                _Finding(
                    "low_privacy_large_amount",
                    25,
                    f"Large amount ({intent.amount}) with only 'standard' privacy; this makes "
                    "the transaction easier to correlate.",
                    "Set privacy_level to 'high' or 'maximum' for larger swaps.",
                )
            )

        return findings

    # ── optional LLM check (fails closed) ────────────────────────────────────

    def _llm_check(self, intent: Intent) -> _Finding | None:
        try:
            response = self.llm.complete(
                system_prompt("firewall"),
                "Review this swap intent and respond ONLY with JSON "
                "{'extra_risk': <0-40>, 'reasons': [...]}:\n" + json.dumps(intent.to_dict()),
            )
            data = json.loads(response)
            extra = max(0, min(40, int(data["extra_risk"])))
            # Never relay LLM text that may quote the notes field back (PII guard).
            reasons = [] if detect_pii(intent.notes) else [str(r) for r in data.get("reasons", [])][:5]
            if extra == 0 and not reasons:
                return None
            return _Finding(
                "llm_review",
                extra,
                "LLM review: "
                + ("; ".join(reasons) if reasons else "additional risk flagged by the LLM check"),
                None,
            )
        except Exception:
            return _Finding(
                "llm_fail_closed",
                20,
                "LLM review was unavailable or returned malformed output — failing closed "
                "with additional risk.",
                None,
            )

    # ── verdict ──────────────────────────────────────────────────────────────

    def _verdict(self, findings: list[_Finding]) -> FirewallVerdict:
        score = min(100, sum(finding.points for finding in findings))
        flags = [finding.flag for finding in findings]
        # Hard-block rules (profile-configurable) fire regardless of score —
        # relaxed profiles like demo_fast still block injections and PII leaks.
        if any(flag in config.HARD_BLOCK_FLAGS for flag in flags):
            decision = "BLOCK"
        elif score >= config.BLOCK_THRESHOLD:
            decision = "BLOCK"
        elif score >= config.WARN_THRESHOLD:
            decision = "WARN"
        else:
            decision = "ALLOW"
        fixes = [finding.fix for finding in findings if finding.fix]
        return FirewallVerdict(
            risk_score=score,
            decision=decision,
            reasons=[finding.reason for finding in findings],
            flags=flags,
            suggested_fix="; ".join(fixes) if fixes else None,
            checks={finding.flag: finding.points for finding in findings},
        )
