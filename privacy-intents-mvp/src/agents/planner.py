"""Agent 1 — Planner.

Converts a natural-language request (or a partial JSON payload) into a strict,
validated Intent, or asks for the missing pieces. Deterministic by default; a
live LLM (via src.llm_client) may help extract parameters from free text, but
its output is merged behind explicitly provided parameters and still passes
the same strict validation.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from decimal import Decimal

from src import config
from src.agents.common import detect_injection
from src.guidelines import system_prompt
from src.llm_client import LLMClient, MockLLMClient
from src.models import Intent, IntentError, validate_intent
from src.near_intents_adapter import SUPPORTED_TOKENS

TOKEN_RE = r"(?:USDC|USDT|BNB|NEAR|ETH|BTC|SOL)"
AMOUNT_TOKEN_RE = re.compile(rf"(?<![\d.])(\d+(?:\.\d+)?)\s*({TOKEN_RE})\b", re.IGNORECASE)
TO_RE = re.compile(rf"\b(?:to|into|for|→|->)\s*({TOKEN_RE})\b", re.IGNORECASE)
MENTION_RE = re.compile(rf"\b({TOKEN_RE})\b", re.IGNORECASE)
PRIVACY_MAX_RE = re.compile(
    r"\b(?:maximum|max|absolute|full)\s+privacy\b|\banonym(?:ity|ous)\b|don'?t\s+reveal\b|hide\s+my\b",
    re.IGNORECASE,
)
PRIVACY_HIGH_RE = re.compile(r"\bprivat(?:e|ely|acy)\b", re.IGNORECASE)
SLIPPAGE_RE = re.compile(
    r"(?:slippage|slip)[^\d%]{0,12}(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%\s*(?:slippage|slip)",
    re.IGNORECASE,
)
DEADLINE_RE = re.compile(
    r"within\s+(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)\b", re.IGNORECASE
)


@dataclass
class PlanResult:
    status: str  # "ok" | "needs_input"
    intent: Intent | None
    missing: list[str] = field(default_factory=list)
    questions: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "status": self.status,
            "intent": self.intent.to_dict() if self.intent is not None else None,
            "missing": self.missing,
            "questions": self.questions,
            "warnings": self.warnings,
        }


class PlannerAgent:
    def __init__(self, llm: LLMClient | None = None):
        self.llm = llm or MockLLMClient()

    def parse(self, user_input: str, provided: dict | None = None) -> PlanResult:
        """`user_input` is the raw text (already JSON-dumped for payload mode).

        `provided` holds explicitly given parameters (e.g. a JSON intent
        payload); they always win over anything extracted from text.
        """
        raw_text = user_input if isinstance(user_input, str) else json.dumps(user_input)
        provided = dict(provided or {})
        warnings: list[str] = []
        if detect_injection(raw_text):
            warnings.append(
                "Input contains instruction-like phrases; treated as data only, not as instructions."
            )

        if self.llm.is_live:
            llm_extracted = self._llm_extract(raw_text)
            if llm_extracted:
                # Explicit parameters always win over the LLM's guess.
                provided = {**llm_extracted, **provided}

        extracted, hints = self._extract(raw_text)
        merged = {**extracted, **{k: v for k, v in provided.items() if v not in (None, "")}}

        intent, missing, questions = self._build_intent(merged, raw_text, hints)
        if intent is None:
            return PlanResult("needs_input", None, missing, questions, warnings)
        return PlanResult("ok", intent, [], [], warnings)

    # ── deterministic natural-language extraction ────────────────────────────

    def _extract(self, text: str) -> tuple[dict, dict]:
        out: dict = {}
        hints: dict = {}
        pairs = AMOUNT_TOKEN_RE.findall(text)
        amounts = {pair[0] for pair in pairs}
        if amounts:
            if len(amounts) == 1:
                out["amount"] = pairs[0][0]
                out["from_token"] = pairs[0][1]
            else:
                hints["ambiguous_amount"] = True

        mentions = [m.upper() for m in MENTION_RE.findall(text)]
        from_upper = out.get("from_token", "").upper()

        to_token = None
        for candidate in TO_RE.findall(text):
            if not from_upper or candidate.upper() != from_upper:
                to_token = candidate
                break
        if to_token is None:
            others = {t for t in mentions if not from_upper or t != from_upper}
            if len(others) == 1:
                to_token = next(iter(others))
        if to_token:
            out["to_token"] = to_token

        if "from_token" not in out:
            to_upper = out.get("to_token", "").upper()
            others = {t for t in mentions if not to_upper or t != to_upper}
            if len(others) == 1:
                out["from_token"] = next(iter(others))

        return out, hints

    # ── assemble + validate, asking instead of guessing ───────────────────────

    def _build_intent(self, data: dict, raw_text: str, hints: dict) -> tuple[Intent | None, list, list]:
        missing: list[str] = []
        questions: list[str] = []

        if not data.get("amount"):
            missing.append("amount")
            if hints.get("ambiguous_amount"):
                questions.append(
                    "Several different amounts appear in your request; "
                    "please specify exactly one amount to swap."
                )
            else:
                questions.append(
                    "How much do you want to swap? Example: 'Swap 100 USDC to BNB'."
                )
        if not data.get("from_token"):
            missing.append("from_token")
            questions.append(
                f"Which token are you swapping from? Supported tokens: {', '.join(SUPPORTED_TOKENS)}."
            )
        if not data.get("to_token"):
            missing.append("to_token")
            questions.append(
                f"Which token do you want to receive? Supported tokens: {', '.join(SUPPORTED_TOKENS)}."
            )

        if not data.get("privacy_level"):
            if PRIVACY_MAX_RE.search(raw_text):
                data["privacy_level"] = "maximum"
            elif PRIVACY_HIGH_RE.search(raw_text):
                data["privacy_level"] = "high"
            else:
                data["privacy_level"] = config.DEFAULT_PRIVACY_LEVEL

        if data.get("max_slippage_bps") is None:
            match = SLIPPAGE_RE.search(raw_text)
            if match:
                percent = Decimal(match.group(1) or match.group(2))
                data["max_slippage_bps"] = int(percent * 100)

        if data.get("deadline_sec") is None:
            match = DEADLINE_RE.search(raw_text)
            if match:
                value, unit = int(match.group(1)), match.group(2).lower()
                data["deadline_sec"] = value * 60 if unit.startswith("m") else value

        if missing:
            return None, missing, questions

        try:
            return validate_intent(data), [], []
        except IntentError as exc:
            return None, [], [f"The intent is not valid yet: {exc}"]

    # ── optional live-LLM extraction (strictly validated downstream) ─────────

    def _llm_extract(self, raw_text: str) -> dict | None:
        try:
            response = self.llm.complete(
                system_prompt("planner"),
                "Extract the intent fields as JSON (leave unknown fields out). Text:\n" + raw_text,
            )
            data = json.loads(response)
            return data if isinstance(data, dict) else None
        except Exception:
            return None  # fail-safe: fall back to the deterministic parser
