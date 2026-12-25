"""Pipeline orchestration: User Input -> Planner -> Firewall -> Validator.

Produces a step-by-step trace (one entry per stage) that the demo CLI renders.
The Validator only runs when the Firewall ALLOWed the intent (or the user
confirmed a WARN); a BLOCK stops the pipeline before any quote is fetched.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Callable

from src.agents.firewall import FirewallAgent, FirewallVerdict
from src.agents.planner import PlanResult, PlannerAgent
from src.agents.validator import ValidatorAgent, ValidatorResult
from src.llm_client import get_llm_client
from src.near_intents_adapter import MockNearIntentsAdapter, NearIntentsAdapter


@dataclass
class PipelineResult:
    final_status: str  # submitted | rejected_all_quotes | blocked_by_firewall | needs_input | awaiting_confirmation
    plan: PlanResult
    verdict: FirewallVerdict | None
    validation: ValidatorResult | None
    steps: list[dict] = field(default_factory=list)


def run_pipeline(
    user_input: str | dict,
    *,
    llm=None,
    adapter: NearIntentsAdapter | None = None,
    confirm_warn: Callable[[FirewallVerdict], bool] | None = None,
) -> PipelineResult:
    """`user_input` is natural-language text or a JSON intent payload (dict).

    `confirm_warn` decides whether a WARN verdict proceeds; when it is None the
    WARN is auto-confirmed and the trace says so (demo-friendly default).
    """
    llm = llm or get_llm_client()
    adapter = adapter or MockNearIntentsAdapter()
    raw_text = user_input if isinstance(user_input, str) else json.dumps(user_input, sort_keys=True)
    provided = user_input if isinstance(user_input, dict) else None

    steps: list[dict] = []

    # ── Agent 1: Planner ──────────────────────────────────────────────────────
    plan = PlannerAgent(llm).parse(raw_text, provided)
    steps.append({"step": "planner", "title": "Planner — intent extraction", "output": plan.to_dict()})
    if plan.status != "ok" or plan.intent is None:
        return PipelineResult("needs_input", plan, None, None, steps)

    # ── Agent 2: Firewall ─────────────────────────────────────────────────────
    verdict = FirewallAgent(llm).evaluate(plan.intent, raw_text)
    steps.append({"step": "firewall", "title": "Firewall — risk review", "output": verdict.to_dict()})
    if verdict.decision == "BLOCK":
        return PipelineResult("blocked_by_firewall", plan, verdict, None, steps)
    if verdict.decision == "WARN":
        if confirm_warn is None:
            steps.append(
                {
                    "step": "user",
                    "title": "User confirmation",
                    "output": {
                        "confirmed": True,
                        "note": "WARN auto-confirmed for this run (pass confirm_warn to decide manually).",
                    },
                }
            )
        elif confirm_warn(verdict):
            steps.append({"step": "user", "title": "User confirmation", "output": {"confirmed": True}})
        else:
            steps.append({"step": "user", "title": "User confirmation", "output": {"confirmed": False}})
            return PipelineResult("awaiting_confirmation", plan, verdict, None, steps)

    # ── Agent 3: Validator (quotes + selection + submission) ──────────────────
    validation = ValidatorAgent(adapter=adapter, llm=llm).evaluate(plan.intent)
    steps.append(
        {
            "step": "validator",
            "title": "Validator — quote comparison & submission",
            "output": validation.to_dict(),
        }
    )
    final = "submitted" if validation.decision == "selected" else "rejected_all_quotes"
    return PipelineResult(final, plan, verdict, validation, steps)
