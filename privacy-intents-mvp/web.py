#!/usr/bin/env python3
"""Minimal zero-dependency web UI for the 3-agent privacy intent pipeline.

Run locally with:

    python3 web.py                 # http://127.0.0.1:8765 — mock LLM + mock adapter
    python3 web.py --agent-api     # read-only Agent API dry quotes (never live)
    python3 web.py --policy strict_paranoid --port 8080

The UI exposes:
- a natural-language / JSON intent input and a policy-profile selector
- the full Planner → Firewall → Validator trace
- a human-in-the-loop WARN review panel (approve safe version / original / cancel)
- a redacted Markdown audit bundle download
- an always-visible mode banner (mock/live LLM, mock/agent_api_dry_run adapter,
  DRY-RUN ONLY execution).

Security notes: stdlib only, binds to loopback by default, serves no external
assets, renders all server data via textContent (no HTML injection), caps
request bodies, serializes pipeline runs because policy thresholds are global,
and returns only redacted responses/audit text.
"""
from __future__ import annotations

import argparse
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from src import config, telemetry
from src.agents.firewall import sanitize_intent
from src.exporters import render_audit
from src.llm_client import get_llm_client
from src.models import Intent
from src.near_intents_adapter import create_adapter
from src.pipeline import run_pipeline

MAX_BODY_BYTES = 64 * 1024
WARN_ACTIONS = {"sanitize", "original", "cancel"}
INTENT_FIELDS = (
    "from_token",
    "to_token",
    "amount",
    "privacy_level",
    "max_slippage_bps",
    "deadline_sec",
    "notes",
)


class WebApp:
    """Framework-free application object shared by the HTTP handler and tests."""

    def __init__(self, *, adapter=None, llm=None, default_profile: str | None = None):
        self.adapter = adapter or create_adapter("mock")
        self.llm = llm or get_llm_client()
        self.default_profile = default_profile or config.DEFAULT_PROFILE
        if self.default_profile not in config.available_profiles():
            raise ValueError(f"unknown policy profile: {self.default_profile!r}")
        self._lock = threading.Lock()

    def mode_info(self) -> dict:
        return {
            "llm": "live" if getattr(self.llm, "is_live", False) else "mock",
            "adapter": getattr(self.adapter, "mode", "mock"),
            "execution": "dry_run_only",
            "live_execution": False,
            "label": "DRY-RUN ONLY — no live trades are ever submitted",
        }

    def config_payload(self) -> dict:
        return {
            "profiles": [
                {"name": name, "description": description}
                for name, description in sorted(config.available_profiles().items())
            ],
            "default_profile": self.default_profile,
            "mode": self.mode_info(),
        }

    @staticmethod
    def _parse_input(raw_input: object) -> str | dict:
        if isinstance(raw_input, str):
            text = raw_input.strip()
            if not text:
                raise ValueError("input is required")
            if text.startswith("{"):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError:
                    parsed = None
                if isinstance(parsed, dict):
                    return parsed
            return text
        if isinstance(raw_input, dict):
            if not raw_input:
                raise ValueError("input object is empty")
            return raw_input
        raise ValueError("input must be text or a JSON object")

    @staticmethod
    def _warn_review(intent: Intent, verdict=None) -> dict:
        sanitized, changes = sanitize_intent(intent)
        original_data = intent.to_dict()
        sanitized_data = sanitized.to_dict()
        rows = [
            {
                "field": field,
                "original": original_data.get(field),
                "sanitized": sanitized_data.get(field),
                "changed": original_data.get(field) != sanitized_data.get(field),
            }
            for field in INTENT_FIELDS
        ]
        return {
            "risk_score": getattr(verdict, "risk_score", None),
            "reasons": list(getattr(verdict, "reasons", []) or []),
            "suggested_fix": getattr(verdict, "suggested_fix", None),
            "original_intent": original_data,
            "sanitized_intent": sanitized_data,
            "changes": changes,
            "diff": rows,
        }

    def run(
        self,
        raw_input: object,
        *,
        policy: str | None = None,
        warn_action: str | None = None,
    ) -> dict:
        user_input = self._parse_input(raw_input)
        if policy is not None and not isinstance(policy, str):
            raise ValueError("policy must be a string")
        profile = (policy or self.default_profile).strip()
        if profile not in config.available_profiles():
            raise ValueError(
                f"unknown policy profile {profile!r}; available: "
                + ", ".join(sorted(config.available_profiles()))
            )
        if warn_action in (None, "", "none"):
            warn_action = None
        elif not isinstance(warn_action, str) or warn_action not in WARN_ACTIONS:
            raise ValueError("warn_action must be one of: sanitize, original, cancel")

        with self._lock:
            previous_profile = config.active_profile()
            try:
                config.set_profile(profile)

                def resolve_warn(_verdict, intent: Intent) -> Intent | None:
                    if warn_action == "cancel":
                        return None
                    if warn_action == "original":
                        return intent
                    # "sanitize" (or a resolved WARN): safe version unless there
                    # is nothing to sanitize.
                    sanitized, changes = sanitize_intent(intent)
                    return sanitized if changes else intent

                # No action yet means "pause and show the WARN review panel"
                # for every profile (the web UI is human-in-the-loop). Passing
                # an action counts as explicit human approval for strict profiles.
                handler = resolve_warn if warn_action is not None else (lambda _v, _i: None)
                result = run_pipeline(
                    user_input,
                    llm=self.llm,
                    adapter=self.adapter,
                    on_warn=handler,
                )
                pending_warn = (
                    warn_action is None
                    and result.verdict is not None
                    and result.verdict.decision == "WARN"
                    and result.final_status == "awaiting_confirmation"
                )
                review = (
                    self._warn_review(result.plan.intent, result.verdict)
                    if pending_warn
                    else None
                )
                payload = {
                    "mode": {
                        "llm": result.llm_mode,
                        "adapter": result.adapter_mode,
                        "execution": result.execution_mode,
                    },
                    "profile": profile,
                    "final_status": result.final_status,
                    "pending_warn": pending_warn,
                    "warn_review": review,
                    "steps": result.steps,
                    "audit_md": render_audit(result, fmt="md"),
                }
                # Everything returned to the browser passes the redaction layer.
                return telemetry.redact(payload)
            finally:
                config.set_profile(previous_profile)


PAGE_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Confidential Intents — 3-Agent Privacy MVP</title>
<style>
  :root { color-scheme: dark; --bg:#0b1020; --panel:#121a31; --line:#243154;
          --text:#e7ecf7; --muted:#9aa8c7; --accent:#67e8f9; --warn:#fbbf24;
          --bad:#f87171; --good:#34d399; }
  * { box-sizing: border-box; }
  body { margin:0; font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
         background: var(--bg); color: var(--text); }
  header { padding: 18px 22px; border-bottom:1px solid var(--line); background:#0e1529; }
  h1 { margin:0 0 6px; font-size: 20px; }
  .sub { color:var(--muted); font-size:13px; }
  #mode-banner { margin-top:10px; display:inline-block; padding:6px 10px; border-radius:6px;
                 background:#3b2a08; color:#fde68a; border:1px solid #8a6414;
                 font-weight:600; font-size:13px; }
  main { max-width: 1100px; margin: 0 auto; padding: 20px; display:grid; gap:16px; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px; }
  label { display:block; font-size:13px; color:var(--muted); margin-bottom:5px; }
  textarea, select { width:100%; background:#0b1224; color:var(--text);
                     border:1px solid var(--line); border-radius:7px; padding:9px; font:inherit; }
  textarea { min-height:84px; resize:vertical; }
  .row { display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end; margin-top:12px; }
  .grow { flex:1 1 260px; }
  button { cursor:pointer; border:1px solid #35508f; background:#1d3a78; color:#fff;
           border-radius:7px; padding:9px 14px; font-weight:600; font:inherit; }
  button:hover:not(:disabled) { background:#284c98; }
  button:disabled { opacity:.45; cursor:not-allowed; }
  button.safe { background:#0f5132; border-color:#1c7a4f; }
  button.danger { background:#5b1d24; border-color:#8d2d37; }
  .status { font-weight:700; }
  .status.good { color:var(--good); } .status.warn { color:var(--warn); }
  .status.bad { color:var(--bad); }
  .error { color:var(--bad); white-space:pre-wrap; }
  table { width:100%; border-collapse:collapse; margin-top:10px; font-size:13px; }
  th, td { border:1px solid var(--line); padding:6px 8px; text-align:left;
           vertical-align:top; word-break:break-word; }
  th { color:var(--muted); background:#0d1428; }
  tr.changed td { background:#2a220e; }
  pre { margin:8px 0 0; padding:10px; background:#080d1a; border:1px solid var(--line);
        border-radius:7px; overflow:auto; font-size:12.5px; white-space:pre-wrap;
        word-break:break-word; }
  details.step { border:1px solid var(--line); border-radius:7px; padding:8px 10px; margin-top:8px; }
  details.step summary { cursor:pointer; font-weight:600; }
  #warn-panel { border-color:#8a6414; background:#1d1708; }
  #warn-panel h2 { margin:0 0 6px; font-size:16px; color:#fde68a; }
  .muted { color:var(--muted); }
  .hidden { display:none !important; }
</style>
</head>
<body>
<header>
  <h1>Confidential Intents — 3-Agent Privacy MVP</h1>
  <div class="sub">Planner → Firewall → Validator · zero-key deterministic mock by default · redacted trace &amp; audit</div>
  <div id="mode-banner" role="status">Loading mode…</div>
</header>
<main>
  <section class="card">
    <label for="input">Swap request (natural language, or a JSON intent payload)</label>
    <textarea id="input" spellcheck="false">Swap 100 USDC to BNB privately</textarea>
    <div class="row">
      <div class="grow">
        <label for="policy">Policy profile</label>
        <select id="policy"></select>
        <div id="policy-desc" class="sub" style="margin-top:4px"></div>
      </div>
      <button id="run-btn" type="button">Run pipeline</button>
      <button id="audit-btn" type="button" disabled>Download audit (.md)</button>
    </div>
    <div id="error" class="error" role="alert" style="margin-top:10px"></div>
  </section>

  <section id="warn-panel" class="card hidden" aria-live="polite">
    <h2>Firewall WARN — review required</h2>
    <div id="warn-reasons" class="muted"></div>
    <div id="warn-diff"></div>
    <div class="row">
      <button id="approve-safe" class="safe" type="button">Approve safe version</button>
      <button id="approve-original" type="button">Proceed with original</button>
      <button id="cancel-warn" class="danger" type="button">Cancel</button>
    </div>
  </section>

  <section class="card">
    <div><span class="muted">Final status:</span> <span id="status" class="status">—</span></div>
    <div id="trace" style="margin-top:8px"><span class="muted">Run a request to see the step-by-step trace.</span></div>
  </section>
</main>
<script>
(function () {
  "use strict";
  const el = (id) => document.getElementById(id);
  let auditMd = "";
  let busy = false;

  function modeText(mode) {
    return "DRY-RUN ONLY · execution=" + mode.execution + " · LLM=" + mode.llm + " · adapter=" + mode.adapter;
  }

  function setBusy(value) {
    busy = value;
    el("run-btn").disabled = value;
    el("audit-btn").disabled = value || !auditMd;
    ["approve-safe", "approve-original", "cancel-warn"].forEach((id) => { el(id).disabled = value; });
  }

  function setError(message) {
    el("error").textContent = message || "";
  }

  function statusClass(status) {
    if (status === "submitted") return "status good";
    if (status === "awaiting_confirmation" || status === "needs_input") return "status warn";
    if (status === "blocked_by_firewall" || status === "rejected_all_quotes") return "status bad";
    return "status";
  }

  async function loadConfig() {
    try {
      const res = await fetch("/api/config");
      const cfg = await res.json();
      if (!res.ok) throw new Error(cfg.error || "config failed");
      el("mode-banner").textContent = modeText(cfg.mode) + " · " + cfg.mode.label;
      const select = el("policy");
      select.replaceChildren();
      for (const profile of cfg.profiles) {
        const option = document.createElement("option");
        option.value = profile.name;
        option.textContent = profile.name;
        if (profile.name === cfg.default_profile) option.selected = true;
        select.appendChild(option);
      }
      updatePolicyDescription(cfg.profiles);
    } catch (err) {
      el("mode-banner").textContent = "Mode unavailable";
      setError("Could not load config: " + err.message);
    }
  }

  let profiles = [];
  function updatePolicyDescription(list) {
    if (list) profiles = list;
    const selected = profiles.find((p) => p.name === el("policy").value);
    el("policy-desc").textContent = selected ? selected.description : "";
  }

  function renderWarn(data) {
    const panel = el("warn-panel");
    const reasons = el("warn-reasons");
    const diff = el("warn-diff");
    reasons.replaceChildren();
    diff.replaceChildren();
    if (!data.pending_warn || !data.warn_review) {
      panel.classList.add("hidden");
      return;
    }
    panel.classList.remove("hidden");
    const review = data.warn_review;
    const reasonLines = [];
    if (review.risk_score !== null && review.risk_score !== undefined) {
      reasonLines.push("risk_score: " + review.risk_score);
    }
    for (const reason of (review.reasons || [])) reasonLines.push("• " + reason);
    if (review.suggested_fix) reasonLines.push("Suggested fix: " + review.suggested_fix);
    for (const change of (review.changes || [])) reasonLines.push("Sanitizer: " + change);
    for (const line of reasonLines) {
      const div = document.createElement("div");
      div.textContent = line;
      reasons.appendChild(div);
    }

    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const label of ["field", "original", "sanitized", "changed"]) {
      const th = document.createElement("th");
      th.textContent = label;
      headRow.appendChild(th);
    }
    head.appendChild(headRow);
    table.appendChild(head);
    const body = document.createElement("tbody");
    for (const row of (review.diff || [])) {
      const tr = document.createElement("tr");
      if (row.changed) tr.className = "changed";
      for (const value of [row.field, row.original, row.sanitized, row.changed ? "yes" : "no"]) {
        const td = document.createElement("td");
        td.textContent = (value === null || value === undefined) ? "" : String(value);
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    diff.appendChild(table);
  }

  function renderTrace(steps) {
    const container = el("trace");
    container.replaceChildren();
    if (!steps || !steps.length) {
      const span = document.createElement("span");
      span.className = "muted";
      span.textContent = "No trace steps returned.";
      container.appendChild(span);
      return;
    }
    steps.forEach((step, index) => {
      const details = document.createElement("details");
      details.className = "step";
      details.open = true;
      const summary = document.createElement("summary");
      summary.textContent = (index + 1) + ". " + step.title;
      details.appendChild(summary);
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(step.output, null, 2);
      details.appendChild(pre);
      container.appendChild(details);
    });
  }

  function render(data) {
    auditMd = data.audit_md || "";
    el("mode-banner").textContent = modeText(data.mode) + " · DRY-RUN ONLY — no live trades are ever submitted";
    const status = el("status");
    status.textContent = data.final_status;
    status.className = statusClass(data.final_status);
    renderWarn(data);
    renderTrace(data.steps);
    el("audit-btn").disabled = busy || !auditMd;
  }

  async function runPipeline(warnAction) {
    if (busy) return;
    setError("");
    const input = el("input").value;
    if (!input.trim()) {
      setError("Enter a swap request first.");
      return;
    }
    setBusy(true);
    try {
      const payload = { input: input, policy: el("policy").value };
      if (warnAction) payload.warn_action = warnAction;
      const res = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      render(data);
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  el("run-btn").addEventListener("click", () => runPipeline());
  el("approve-safe").addEventListener("click", () => runPipeline("sanitize"));
  el("approve-original").addEventListener("click", () => runPipeline("original"));
  el("cancel-warn").addEventListener("click", () => runPipeline("cancel"));
  el("policy").addEventListener("change", () => updatePolicyDescription());
  el("input").addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") runPipeline();
  });
  el("audit-btn").addEventListener("click", () => {
    if (!auditMd) return;
    const blob = new Blob([auditMd], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "privacy_intent_audit.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });

  loadConfig();
})();
</script>
</body>
</html>
"""


class WebHandler(BaseHTTPRequestHandler):
    server_version = "PrivacyIntentsMVP/1.0"

    def log_message(self, fmt, *args):  # noqa: A002 — silence default request logging
        return

    @property
    def app(self) -> WebApp:
        return self.server.app  # type: ignore[attr-defined]

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
            "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def do_GET(self) -> None:  # noqa: N802 — http.server naming
        path = urlsplit(self.path).path
        if path == "/":
            self._send(200, PAGE_HTML.encode("utf-8"), "text/html; charset=utf-8")
        elif path == "/api/config":
            self._send_json(200, self.app.config_payload())
        elif path == "/healthz":
            self._send_json(200, {"ok": True})
        else:
            self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802 — http.server naming
        path = urlsplit(self.path).path
        if path != "/api/run":
            self._send_json(404, {"error": "not found"})
            return
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            self._send_json(415, {"error": "Content-Type must be application/json"})
            return
        try:
            length = int(self.headers.get("Content-Length") or "")
        except ValueError:
            self._send_json(400, {"error": "Content-Length is required"})
            return
        if length <= 0:
            self._send_json(400, {"error": "request body is required"})
            return
        if length > MAX_BODY_BYTES:
            self._send_json(413, {"error": "request body is too large"})
            return
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"error": "request body must be valid JSON"})
            return
        if not isinstance(payload, dict):
            self._send_json(400, {"error": "request body must be a JSON object"})
            return
        try:
            result = self.app.run(
                payload.get("input"),
                policy=payload.get("policy"),
                warn_action=payload.get("warn_action"),
            )
        except ValueError as exc:
            self._send_json(400, {"error": telemetry.redact_text(str(exc))})
            return
        except Exception:  # noqa: BLE001 — never leak internals to the browser
            self._send_json(500, {"error": "internal error while running the pipeline"})
            return
        self._send_json(200, result)


def make_server(host: str, port: int, app: WebApp) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), WebHandler)
    server.app = app  # type: ignore[attr-defined]
    server.daemon_threads = True
    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Minimal web UI for the 3-agent privacy pipeline")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="port (default: 8765)")
    parser.add_argument(
        "--policy",
        choices=sorted(config.available_profiles()),
        help="default policy profile (default: balanced_defi)",
    )
    parser.add_argument(
        "--agent-api",
        action="store_true",
        help="use the read-only Agent API dry-quote adapter (requires API key + AGENT_ID)",
    )
    args = parser.parse_args()

    adapter = create_adapter("agent_api" if args.agent_api else "mock")
    if args.agent_api and (
        not getattr(adapter, "api_key", "") or not getattr(adapter, "agent_id", "")
    ):
        print(
            "Agent API mode requires NEAR_INTENTS_AGENT_API_KEY and AGENT_ID in .env "
            "(dry-run only; no grant token is needed).",
            file=sys.stderr,
        )
        sys.exit(2)

    app = WebApp(adapter=adapter, default_profile=args.policy)
    server = make_server(args.host, args.port, app)
    mode = app.mode_info()
    print(
        f"Serving http://{args.host}:{args.port} · LLM={mode['llm']} · "
        f"adapter={mode['adapter']} · execution={mode['execution']} (no live trades)"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
