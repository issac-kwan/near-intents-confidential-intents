"""Agent 3 — Quote Validator / Executor.

Runs only when the Firewall returned ALLOW (or the user confirmed a WARN).
Fetches solver quotes through the NEAR Intents adapter, rejects every quote
that fails the intent's thresholds (privacy rating, max fee, max slippage),
selects the best valid quote, explains why in plain language, and submits it.
If no quote qualifies, nothing is submitted.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from decimal import Decimal

from src import config
from src.llm_client import LLMClient, MockLLMClient
from src.models import Intent
from src.near_intents_adapter import MockNearIntentsAdapter, NearIntentsAdapter, Quote

REQUIRED_PRIVACY_RATING = {"standard": 3, "high": 4, "maximum": 5}


@dataclass
class RejectedQuote:
    quote_id: str
    reasons: list[str]


@dataclass
class ValidatorResult:
    decision: str  # "selected" | "reject_all"
    selected: Quote | None
    rejected: list[RejectedQuote]
    explanation: str
    submission: dict | None
    quotes: list[Quote] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "decision": self.decision,
            "selected": asdict(self.selected) if self.selected is not None else None,
            "rejected": [{"quote_id": r.quote_id, "reasons": r.reasons} for r in self.rejected],
            "explanation": self.explanation,
            "submission": self.submission,
            "quotes": [asdict(q) for q in self.quotes],
        }


class ValidatorAgent:
    def __init__(
        self,
        adapter: NearIntentsAdapter | None = None,
        llm: LLMClient | None = None,
    ):
        self.adapter = adapter or MockNearIntentsAdapter()
        self.llm = llm or MockLLMClient()

    def evaluate(self, intent: Intent, quotes: list[Quote] | None = None) -> ValidatorResult:
        if quotes is None:
            quotes = self.adapter.get_quotes(intent)
        required = REQUIRED_PRIVACY_RATING[intent.privacy_level]

        rejected: list[RejectedQuote] = []
        valid: list[Quote] = []
        for quote in quotes:
            problems = self._quote_problems(quote, intent, required)
            if problems:
                rejected.append(RejectedQuote(quote.quote_id, problems))
            else:
                valid.append(quote)

        if not valid:
            return ValidatorResult(
                "reject_all", None, rejected, self._explain_reject_all(rejected, quotes), None, quotes
            )

        best = max(valid, key=lambda q: (Decimal(q.output_amount), -q.fee_bps))
        submission = self.adapter.submit_intent(best.quote_id, intent)
        explanation = self._explain_selection(best, valid, rejected, intent, required)
        return ValidatorResult("selected", best, rejected, explanation, submission, quotes)

    # ── thresholds ───────────────────────────────────────────────────────────

    def _quote_problems(self, quote: Quote, intent: Intent, required: int) -> list[str]:
        problems: list[str] = []
        if quote.privacy_rating < required:
            problems.append(
                f"privacy rating {quote.privacy_rating}/5 is below the {required}/5 required "
                f"for privacy_level '{intent.privacy_level}'"
            )
        if quote.fee_bps > config.MAX_FEE_BPS:
            problems.append(f"fee {quote.fee_bps} bps exceeds the maximum {config.MAX_FEE_BPS} bps")
        if quote.slippage_bps > intent.max_slippage_bps:
            problems.append(
                f"estimated slippage {quote.slippage_bps} bps exceeds your cap of "
                f"{intent.max_slippage_bps} bps"
            )
        if Decimal(quote.output_amount) <= 0:
            problems.append("quoted output is not a positive amount")
        return problems

    # ── plain-language explanations ──────────────────────────────────────────

    def _explain_reject_all(self, rejected: list[RejectedQuote], quotes: list[Quote]) -> str:
        if not quotes:
            return "No quotes were returned by any solver, so nothing was submitted."
        lines = [f"All {len(quotes)} quotes were rejected — nothing was submitted:"]
        for item in rejected:
            lines.append(f"  - {item.quote_id}: " + "; ".join(item.reasons) + ".")
        return "\n".join(lines)

    def _explain_selection(
        self,
        best: Quote,
        valid: list[Quote],
        rejected: list[RejectedQuote],
        intent: Intent,
        required: int,
    ) -> str:
        parts = [
            f"Selected {best.quote_id} from solver '{best.solver}': best output of "
            f"{best.output_amount} {intent.to_token} with fee {best.fee_bps} bps, slippage "
            f"{best.slippage_bps} bps and privacy rating {best.privacy_rating}/5 (your minimum "
            f"for '{intent.privacy_level}' is {required}/5)."
        ]
        others = [q.quote_id for q in valid if q.quote_id != best.quote_id]
        if others:
            parts.append(
                f"Chosen over other valid quotes ({', '.join(others)}) because it offers the "
                "best combination of output amount and fees."
            )
        if rejected:
            parts.append(
                "Rejected: "
                + "; ".join(
                    f"{item.quote_id} — {'; '.join(item.reasons)}" for item in rejected
                )
                + "."
            )
        else:
            parts.append("No other quotes were rejected.")
        return " ".join(parts)
