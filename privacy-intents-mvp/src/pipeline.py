"""Pipeline orchestration: User Input -> Planner -> Firewall -> Validator.

Produces a step-by-step trace (one entry per stage) that the demo CLI renders.
The Validator only runs when the Firewall ALLOWed the intent (or the user
resolved a WARN); a BLOCK stops the pipeline before any quote is fetched.

WARN resolution is human-in-the-loop: pass an `on_warn(verdict, intent)`
callback that returns the intent to continue with (e.g. the auto-sanitized
version) or None to decline. When no callback is given the WARN is
auto-confirmed with the original intent — unless the active profile sets
`require_manual_warn_approval`, in which case the run stops at
`awaiting_confirmation` (explicit `--yes` opt-in counts as manual approval).

Pass `policy="strict_paranoid"` (or any profile from config/policies.json) to
select a profile for THIS run only (via a thread-local policy context, so
concurrent requests never race). The run also gets a request_id and records
per-stage latency; structured JSON events are emitted to stderr.
"""
from __future__ import annotations

import json
import time
from contextlib import nullcontext
from dataclasses import dataclass, field
from typing import Callable

from src import config, observability
from src.agents.firewall import FirewallAgent, FirewallVerdict
from src.agents.planner import PlanResult, PlannerAgent
from src.agents.validator import ValidatorAgent, ValidatorResult
from src.llm_client import get_llm_client
from src.models import Intent
from src.near_intents_adapter import MockNearIntentsAdapter, NearIntentsAdapter
from src.outbound import prepare_outbound_intent

WarnResolver = Callable[[FirewallVerdict, Intent], "Intent | None"]


@dataclass
class PipelineResult:
    final_status: str  # submitted | rejected_all_quotes | blocked_by_firewall | needs_input | awaiting_confirmation
    plan: PlanResult
    verdict: FirewallVerdict | None
    validation: ValidatorResult | None
    steps: list[dict] = field(default_factory=list)
    user_input: str = ""
    llm_mode: str = "mock"  # "mock" | "live"
    adapter_mode: str = "mock"  # "mock" | "agent_api_dry_run"
    execution_mode: str = "dry_run_only"  # live execution is never enabled here
    request_id: str = ""
    profile: str = ""
    timings_ms: dict[str, float] = field(default_factory=dict)


def run_pipeline(
    user_input: str | dict,
    *,
    llm=None,
    adapter: NearIntentsAdapter | None = None,
    on_warn: WarnResolver | None = None,
    policy: str | None = None,
    request_id: str | None = None,
) -> PipelineResult:
    """Run the three-agent pipeline with an isolated per-request policy context.

    `on_warn(verdict, intent)` decides how a WARN proceeds: return the intent
    to continue with (original or sanitized) or None to decline. When it is
    None the WARN is auto-confirmed with the original intent, unless the
    active profile requires manual approval.
    """
    context = config.policy_context(policy) if policy is not None else nullcontext()
    with context:
        return _run_pipeline(user_input, llm=llm, adapter=adapter, on_warn=on_warn, request_id=request_id)


def _run_pipeline(
    user_input: str | dict,
    *,
    llm=None,
    adapter: NearIntentsAdapter | None = None,
    on_warn: WarnResolver | None = None,
    request_id: str | None = None,
) -> PipelineResult:
    request_id = request_id or observability.new_request_id()
    profile = config.active_profile()
    started = time.perf_counter()
    timings: dict[str, float] = {}

    llm = llm or get_llm_client()
    adapter = adapter or MockNearIntentsAdapter()
    llm_mode = "live" if getattr(llm, "is_live", False) else "mock"
    adapter_mode = getattr(adapter, "mode", "mock")
    raw_text = (
        user_input
        if isinstance(user_input, str)
        else json.dumps(user_input, ensure_ascii=False, sort_keys=True)
    )
    provided = user_input if isinstance(user_input, dict) else None

    steps: list[dict] = []

    def elapsed_ms(stage_started: float) -> float:
        return round((time.perf_counter() - stage_started) * 1000, 2)

    def finish(
        final_status: str,
        plan: PlanResult,
        verdict: FirewallVerdict | None,
        validation: ValidatorResult | None,
    ) -> PipelineResult:
        timings["total"] = elapsed_ms(started)
        observability.log_event(
            "pipeline_complete",
            request_id=request_id,
            profile=profile,
            final_status=final_status,
            llm_mode=llm_mode,
            adapter_mode=adapter_mode,
            total_ms=timings["total"],
            timings_ms=dict(timings),
        )
        return PipelineResult(
            final_status,
            plan,
            verdict,
            validation,
            steps=steps,
            user_input=raw_text,
            llm_mode=llm_mode,
            adapter_mode=adapter_mode,
            request_id=request_id,
            profile=profile,
            timings_ms=dict(timings),
        )

    # ── Agent 1: Planner ──────────────────────────────────────────────────────
    stage_started = time.perf_counter()
    plan = PlannerAgent(llm).parse(raw_text, provided)
    timings["planner"] = elapsed_ms(stage_started)
    observability.log_event(
        "stage_complete",
        request_id=request_id,
        stage="planner",
        duration_ms=timings["planner"],
        status=plan.status,
    )
    steps.append({"step": "planner", "title": "Planner — intent extraction", "output": plan.to_dict()})
    if plan.status != "ok" or plan.intent is None:
        return finish("needs_input", plan, None, None)

    # ── Agent 2: Firewall ─────────────────────────────────────────────────────
    stage_started = time.perf_counter()
    verdict = FirewallAgent(llm).evaluate(plan.intent, raw_text)
    timings["firewall"] = elapsed_ms(stage_started)
    observability.log_event(
        "stage_complete",
        request_id=request_id,
        stage="firewall",
        duration_ms=timings["firewall"],
        decision=verdict.decision,
        risk_score=verdict.risk_score,
        flag_count=len(verdict.flags),
    )
    steps.append({"step": "firewall", "title": "Firewall — risk review", "output": verdict.to_dict()})
    if verdict.decision == "BLOCK":
        return finish("blocked_by_firewall", plan, verdict, None)
    if verdict.decision == "WARN":
        if on_warn is None:
            if config.REQUIRE_MANUAL_WARN_APPROVAL:
                steps.append(
                    {
                        "step": "user",
                        "title": "User confirmation",
                        "output": {
                            "confirmed": None,
                            "note": "This profile requires manual approval of WARN decisions "
                            "and no on_warn handler was provided.",
                        },
                    }
                )
                return finish("awaiting_confirmation", plan, verdict, None)
            steps.append(
                {
                    "step": "user",
                    "title": "User confirmation",
                    "output": {
                        "confirmed": True,
                        "sanitized": False,
                        "note": "WARN auto-confirmed with the original intent "
                        "(pass on_warn to review/sanitize).",
                    },
                }
            )
        else:
            resolution = on_warn(verdict, plan.intent)
            if resolution is None:
                steps.append({"step": "user", "title": "User confirmation", "output": {"confirmed": False}})
                return finish("awaiting_confirmation", plan, verdict, None)
            sanitized = resolution.to_dict() != plan.intent.to_dict()
            plan.intent = resolution
            steps.append(
                {
                    "step": "user",
                    "title": "User confirmation",
                    "output": {
                        "confirmed": True,
                        "sanitized": sanitized,
                        **({"sanitized_intent": resolution.to_dict()} if sanitized else {}),
                    },
                }
            )

    # ── Agent 3: Validator (quotes + selection + submission) ──────────────────
    # Outbound boundary: strip notes before anything reaches an adapter.
    outbound_intent = prepare_outbound_intent(plan.intent)
    stage_started = time.perf_counter()
    validation = ValidatorAgent(
        adapter=adapter, llm=llm, price_sanity=config.PRICE_SANITY_CHECK
    ).evaluate(outbound_intent)
    timings["validator"] = elapsed_ms(stage_started)
    observability.log_event(
        "stage_complete",
        request_id=request_id,
        stage="validator",
        duration_ms=timings["validator"],
        decision=validation.decision,
        quote_count=len(validation.quotes),
    )
    steps.append(
        {
            "step": "validator",
            "title": "Validator — quote comparison & submission",
            "output": validation.to_dict(),
        }
    )
    final = "submitted" if validation.decision == "selected" else "rejected_all_quotes"
    return finish(final, plan, verdict, validation)
