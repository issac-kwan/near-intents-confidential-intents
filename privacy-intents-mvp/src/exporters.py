"""Sanitized end-to-end audit bundles.

`export_audit()` packages one pipeline run as Markdown or JSON:

  User Input -> Planner JSON -> Firewall Risk/Diff -> Validator Quote Scores
             -> Dry-Run/Submission Receipt

Everything written to exports/ passes through src.telemetry.redact first, so
the bundle is safe to share by design. `submit_intent()` remains strictly
mocked/dry-run — a real submission backend is a separate adapter
implementation, never an export concern.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from src import config, telemetry
from src.pipeline import PipelineResult

INTENT_FIELDS = (
    "from_token",
    "to_token",
    "amount",
    "privacy_level",
    "max_slippage_bps",
    "deadline_sec",
    "notes",
    "from_chain",
    "to_chain",
)


def _step_output(result: PipelineResult, step_name: str) -> dict | None:
    for step in result.steps:
        if step["step"] == step_name:
            return step["output"]
    return None


def build_bundle(result: PipelineResult, *, llm_mode: str | None = None) -> dict:
    planner = _step_output(result, "planner") or {}
    firewall = _step_output(result, "firewall")
    user = _step_output(result, "user")
    validator = _step_output(result, "validator")

    original_intent = planner.get("intent") or {}
    sanitized_intent = (user or {}).get("sanitized_intent")

    diff_rows: list[dict] = []
    if sanitized_intent:
        for field_name in INTENT_FIELDS:
            before = original_intent.get(field_name)
            after = sanitized_intent.get(field_name)
            diff_rows.append(
                {"field": field_name, "original": before, "sanitized": after, "changed": before != after}
            )

    quote_scores: list[dict] = []
    if validator:
        rejected = {item["quote_id"]: item["reasons"] for item in validator.get("rejected", [])}
        selected_id = (validator.get("selected") or {}).get("quote_id")
        for quote in validator.get("quotes", []):
            quote_id = quote["quote_id"]
            verdict = "selected" if quote_id == selected_id else (
                "rejected" if quote_id in rejected else "valid"
            )
            quote_scores.append({**quote, "verdict": verdict, "reasons": rejected.get(quote_id, [])})

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "request_id": result.request_id,
        "profile": result.profile or config.active_profile(),
        "llm_mode": llm_mode or result.llm_mode,
        "adapter_mode": result.adapter_mode,
        "mode_label": (
            "LIVE READ-ONLY" if result.adapter_mode == "agent_api_dry_run" else "MOCK"
        ),
        "execution_mode": result.execution_mode,
        "final_status": result.final_status,
        "user_input": result.user_input,
        "planner": planner,
        "firewall": firewall,
        "warn_resolution": user,
        "diff": diff_rows,
        "validator": (
            {
                "decision": validator["decision"],
                "explanation": validator["explanation"],
                "quotes": quote_scores,
            }
            if validator
            else None
        ),
        "submission": (validator or {}).get("submission"),
    }


def render_audit(
    result: PipelineResult,
    *,
    fmt: str = "md",
    llm_mode: str | None = None,
) -> str:
    """Return the redacted audit bundle as Markdown or JSON text."""
    if fmt not in ("md", "json"):
        raise ValueError("fmt must be 'md' or 'json'")
    bundle = telemetry.redact(build_bundle(result, llm_mode=llm_mode))
    if fmt == "json":
        return json.dumps(bundle, indent=2, ensure_ascii=False) + "\n"
    return _render_markdown(bundle)


def export_audit(
    result: PipelineResult,
    *,
    fmt: str = "md",
    out_dir: str | Path = "exports",
    llm_mode: str | None = None,
) -> Path:
    """Write a redacted audit bundle; returns the file path."""
    text = render_audit(result, fmt=fmt, llm_mode=llm_mode)

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    path = out / f"audit_{stamp}.{fmt}"
    suffix = 2
    while path.exists():
        # Two exports in the same second must not overwrite each other.
        path = out / f"audit_{stamp}_{suffix}.{fmt}"
        suffix += 1
    path.write_text(text, encoding="utf-8")
    return path


def _md_cell(value: object) -> str:
    """Make a value safe inside a Markdown table cell."""
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", " ")


def _md_quote(text: str) -> str:
    return "\n".join(f"> {line}" if line else ">" for line in str(text).splitlines() or [""])


def _render_markdown(bundle: dict) -> str:
    lines: list[str] = [
        "# Privacy Intent Audit Bundle",
        "",
        f"- **generated_at:** {bundle['generated_at']}",
        f"- **profile:** {bundle['profile']}",
        f"- **llm_mode:** {bundle['llm_mode']}",
        f"- **adapter_mode:** {bundle['adapter_mode']}",
        f"- **mode_label:** {bundle['mode_label']}",
        f"- **execution_mode:** {bundle['execution_mode']}",
        f"- **final_status:** {bundle['final_status']}",
        "",
        "## 1. User Input (redacted)",
        "",
        "```json",
        json.dumps(bundle["user_input"], indent=2, ensure_ascii=False),
        "```",
        "",
        "## 2. Planner — Intent JSON",
        "",
        "```json",
        json.dumps(bundle["planner"], indent=2, ensure_ascii=False),
        "```",
        "",
    ]
    if bundle["firewall"]:
        lines += [
            "## 3. Firewall — Risk & Decision",
            "",
            "```json",
            json.dumps(bundle["firewall"], indent=2, ensure_ascii=False),
            "```",
            "",
        ]
    if bundle["diff"]:
        lines += [
            "### Diff (original → sanitized)",
            "",
            "| field | original | sanitized | changed |",
            "| --- | --- | --- | --- |",
        ]
        for row in bundle["diff"]:
            lines.append(
                f"| {_md_cell(row['field'])} | {_md_cell(row['original'])} | "
                f"{_md_cell(row['sanitized'])} | {'yes' if row['changed'] else 'no'} |"
            )
        lines.append("")
    if bundle["validator"]:
        validator = bundle["validator"]
        lines += [
            "## 4. Validator — Quote Scores",
            "",
            "| quote | solver | fee (bps) | slippage (bps) | output | privacy | verdict | reasons |",
            "| --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
        for quote in validator["quotes"]:
            reasons = "; ".join(quote["reasons"]) or "—"
            lines.append(
                f"| {_md_cell(quote['quote_id'])} | {_md_cell(quote['solver'])} | "
                f"{_md_cell(quote['fee_bps'])} | {_md_cell(quote['slippage_bps'])} | "
                f"{_md_cell(quote['output_amount'])} | {_md_cell(quote['privacy_rating'])}/5 | "
                f"{_md_cell(quote['verdict'])} | {_md_cell(reasons)} |"
            )
        lines += [
            "",
            f"**Decision:** {validator['decision']}",
            "",
            _md_quote(validator["explanation"]),
            "",
        ]
    if bundle["submission"]:
        lines += [
            "## 5. Submission Receipt (dry-run only — no live swap)",
            "",
            "```json",
            json.dumps(bundle["submission"], indent=2, ensure_ascii=False),
            "```",
            "",
        ]
    lines += [
        "---",
        "_Every field passed through the centralized redaction pipeline (src/telemetry.py) before export._",
        "",
    ]
    return "\n".join(lines)
