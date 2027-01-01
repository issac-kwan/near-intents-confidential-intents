#!/usr/bin/env python3
"""Minimal zero-dependency web UI for the 3-agent privacy intent pipeline.

Run locally with:

    python3 web.py                 # http://127.0.0.1:8765 — mock LLM + mock adapter
    python3 web.py --mock          # explicit deterministic mock mode (CI/evals default)
    python3 web.py --agent-api     # production live read-only Agent API dry quotes
    MVP_MODE=live python3 web.py   # same live read-only mode via environment
    python3 web.py --policy strict_paranoid --port 8080

Live read-only mode uses ``AgentApiAdapter`` (``confidential: true``, ``dry: true``)
and FAILS CLOSED at startup / ``/readyz`` (HTTP 503) if the Agent API env vars
are missing. It never silently falls back to mock. ``submit_intent()`` remains
strictly ``DRY_RUN_ONLY`` and no live swap is ever submitted.

The UI exposes:
- a natural-language / JSON intent input and a policy-profile selector
- the full Planner → Firewall → Validator trace
- a human-in-the-loop WARN review panel (approve safe version / original / cancel)
- a redacted Markdown audit bundle download
- an always-visible mode banner (mock/live LLM, mock/agent_api_dry_run adapter,
  DRY-RUN ONLY execution).

Security and reliability notes:
- stdlib only; binds to loopback by default. Binding off-loopback requires a
  bearer token (`--auth-token` or `MVP_WEB_AUTH_TOKEN`), and requests are
  rate-limited per client IP.
- serves no external assets, renders all server data via textContent (no HTML
  injection), caps request bodies, and returns only redacted responses/audit.
- policy selection is per-request (context-local), so concurrent runs with
  different profiles cannot race.
- pipeline runs execute in a bounded worker pool with a server-side request
  deadline; structured JSON logs carry a request id and per-stage latency.
- `/healthz` is liveness; `/readyz` checks adapter readiness (e.g. Agent API
  key/agent id configured) without making network calls.
"""
from __future__ import annotations

import argparse
import hmac
import json
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from src import config, observability, telemetry, token_catalog
from src.agents.firewall import sanitize_intent
from src.audit_store import (
    AUDIT_REF_RE,
    DEFAULT_RETENTION_DAYS,
    AuditStore,
    AuditStoreError,
)
from src.exporters import render_audit
from src.live_execution import LiveExecutor
from src.llm_client import get_llm_client
from src.models import Intent
from src.near_intents_adapter import create_adapter
from src.pipeline import run_pipeline

MAX_BODY_BYTES = 64 * 1024
WARN_ACTIONS = {"sanitize", "original", "cancel"}
DEFAULT_MAX_WORKERS = 4
DEFAULT_REQUEST_DEADLINE_SEC = 60.0
DEFAULT_RATE_LIMIT_PER_MINUTE = 120
DEFAULT_LIVE_RATE_LIMIT_PER_MINUTE = 6
DEFAULT_AUDIT_DB = "data/trivium.db"
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
_AUDIT_REF_FULL_RE = re.compile(AUDIT_REF_RE)

# Public SLA targets. They are deliberately modest and honest for a single
# Railway service backed by a SQLite volume; see docs/SLA.md.
SLA_TARGETS = {
    "availability_monthly_pct": 99.5,
    "p95_latency_ms": {
        "pipeline_readonly": 5000,
        "pipeline_live_llm": 15000,
        "live_quote": 6000,
        "live_status": 2500,
    },
    "audit_write": "synchronous-before-response",
    "live_audit": "write-ahead-before-dispatch",
    "live_availability": "best-effort demo budget; 429/503 when exhausted or upstream is unavailable",
    "rpo_audit": "<= 5 minutes (SQLite WAL on persistent volume)",
    "rto": "single instance redeploy; volume reattached automatically",
}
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


class WebBusyError(RuntimeError):
    """All bounded pipeline worker slots are busy."""


class WebTimeoutError(RuntimeError):
    """A pipeline run exceeded the server-side request deadline."""


class _HttpReject(Exception):
    """Internal control-flow exception for safe 4xx responses."""

    def __init__(self, status: int, message: str, code: str | None = None, headers=None):
        super().__init__(message)
        self.status = int(status)
        self.message = message
        self.code = code or "BAD_REQUEST"
        self.headers = headers or {}


class RateLimiter:
    """In-memory per-key sliding-window rate limiter (single process)."""

    def __init__(self, limit: int, window_sec: float = 60.0, clock=time.monotonic):
        if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
            raise ValueError("rate limit must be a positive integer")
        self.limit = limit
        self.window_sec = float(window_sec)
        self._clock = clock
        self._lock = threading.Lock()
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str) -> float:
        """Record a hit; return 0.0 if allowed, else seconds until retry."""
        now = self._clock()
        cutoff = now - self.window_sec
        with self._lock:
            stamps = [stamp for stamp in self._hits.get(key, []) if stamp > cutoff]
            if len(stamps) >= self.limit:
                self._hits[key] = stamps
                return max(1.0, stamps[0] + self.window_sec - now)
            stamps.append(now)
            self._hits[key] = stamps
            if len(self._hits) > 1024:
                self._hits = {
                    k: v for k, v in self._hits.items() if v and v[-1] > cutoff
                }
            return 0.0


def is_loopback_host(host: str) -> bool:
    return (host or "").strip().lower() in LOOPBACK_HOSTS


def validate_bind_security(host: str, auth_token: str | None) -> str:
    """Fail closed when binding off-loopback without an auth token."""
    token = (auth_token or "").strip()
    if not is_loopback_host(host) and not token:
        raise ValueError(
            "Refusing to bind to a non-loopback host without auth: pass --auth-token "
            "or set MVP_WEB_AUTH_TOKEN."
        )
    return token


WEB_MODE_MOCK = "mock"
WEB_MODE_LIVE = "live"
LIVE_ADAPTER_MODE = "agent_api_dry_run"
_LIVE_MODE_VALUES = {"live", "agent_api", "agent-api", "agent_api_dry_run"}


def resolve_web_mode(
    *,
    mock: bool = False,
    agent_api: bool = False,
    env: dict | None = None,
) -> str:
    """Resolve the runtime adapter mode, failing closed on unknown values.

    Precedence: explicit ``--mock`` > explicit ``--agent-api`` > ``MVP_MODE``
    (``mock`` default, ``live`` selects the read-only Agent API adapter) >
    deterministic mock. Missing credentials are checked later by readiness so
    live mode never silently falls back to mock.
    """
    if mock and agent_api:
        raise ValueError("--mock and --agent-api are mutually exclusive")
    environ = os.environ if env is None else env
    raw = (environ.get("MVP_MODE") or "").strip().lower()
    if raw and raw not in ("mock", *_LIVE_MODE_VALUES):
        raise ValueError("MVP_MODE must be 'mock' or 'live'")
    if mock:
        return WEB_MODE_MOCK
    if agent_api:
        return WEB_MODE_LIVE
    if raw in _LIVE_MODE_VALUES:
        return WEB_MODE_LIVE
    return WEB_MODE_MOCK


def build_web_adapter(mode: str):
    """Create the adapter for a resolved web mode (only selection point)."""
    if mode == WEB_MODE_LIVE:
        return create_adapter("agent_api")
    if mode == WEB_MODE_MOCK:
        return create_adapter("mock")
    raise ValueError(f"unknown web mode: {mode!r}")


def _env_positive_int(name: str, default: int) -> int:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive integer") from exc
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


class WebApp:
    """Framework-free application object shared by the HTTP handler and tests."""

    def __init__(
        self,
        *,
        adapter=None,
        llm=None,
        default_profile: str | None = None,
        max_workers: int = DEFAULT_MAX_WORKERS,
        request_deadline_sec: float = DEFAULT_REQUEST_DEADLINE_SEC,
        rate_limit_per_minute: int = DEFAULT_RATE_LIMIT_PER_MINUTE,
        live_rate_limit_per_minute: int = DEFAULT_LIVE_RATE_LIMIT_PER_MINUTE,
        auth_token: str | None = None,
        audit_store: AuditStore | None = None,
        audit_retention_days: int = DEFAULT_RETENTION_DAYS,
        live_executor=None,
    ):
        self.adapter = adapter or create_adapter("mock")
        self.llm = llm or get_llm_client()
        self.default_profile = default_profile or config.DEFAULT_PROFILE
        if self.default_profile not in config.available_profiles():
            raise ValueError(f"unknown policy profile: {self.default_profile!r}")
        if (
            isinstance(max_workers, bool)
            or not isinstance(max_workers, int)
            or max_workers <= 0
        ):
            raise ValueError("max_workers must be a positive integer")
        if (
            isinstance(request_deadline_sec, bool)
            or not isinstance(request_deadline_sec, (int, float))
            or not math.isfinite(request_deadline_sec)
            or request_deadline_sec <= 0
        ):
            raise ValueError("request_deadline_sec must be a positive number")
        token = auth_token if auth_token is not None else os.environ.get("MVP_WEB_AUTH_TOKEN", "")
        self.auth_token = (token or "").strip()
        self.max_workers = max_workers
        self.request_deadline_sec = float(request_deadline_sec)
        self.rate_limiter = RateLimiter(rate_limit_per_minute)
        self.live_rate_limiter = RateLimiter(live_rate_limit_per_minute)
        self._owns_audit_store = audit_store is None
        self.audit_store = (
            audit_store
            if audit_store is not None
            else AuditStore(":memory:", retention_days=audit_retention_days)
        )
        # Live execution is strictly opt-in: the default WebApp is dry-run only.
        self.live_executor = live_executor
        self._commit = (
            os.environ.get("RAILWAY_GIT_COMMIT_SHA")
            or os.environ.get("MVP_BUILD_SHA")
            or "dev"
        ).strip() or "dev"
        self._started_ts = time.time()
        self._started_mono = time.monotonic()
        self._executor = ThreadPoolExecutor(
            max_workers=max_workers, thread_name_prefix="pipeline"
        )
        self._slots = threading.BoundedSemaphore(max_workers)
        self._closed = False

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            self._executor.shutdown(wait=False, cancel_futures=True)
            if self._owns_audit_store:
                self.audit_store.close()

    def wait_idle(self, timeout: float = 5.0) -> bool:
        """Wait until no pipeline worker is active (probe only; never blocks work)."""
        deadline = time.monotonic() + float(timeout)
        while time.monotonic() < deadline:
            if self._slots.acquire(blocking=False):
                self._slots.release()
                return True
            time.sleep(0.005)
        return False

    def mode_info(self) -> dict:
        adapter_mode = getattr(self.adapter, "mode", "mock")
        live_enabled = bool(
            self.live_executor is not None
            and getattr(self.live_executor, "enabled", False)
        )
        live_read_only = (
            adapter_mode == LIVE_ADAPTER_MODE or adapter_mode.startswith("agent_api")
        ) and not live_enabled
        if live_enabled:
            label = "LIVE DEMO ENABLED — grant-bounded capped swaps; dry-run by default otherwise"
            mode_label = "LIVE"
        else:
            label = "DRY-RUN ONLY — no live trades are ever submitted"
            mode_label = "LIVE READ-ONLY" if live_read_only else "MOCK"
        return {
            "llm": "live" if getattr(self.llm, "is_live", False) else "mock",
            "adapter": adapter_mode,
            "adapter_mode": adapter_mode,
            "execution": "live" if live_enabled else "dry_run_only",
            "execution_mode": "live" if live_enabled else "dry_run_only",
            "live_execution": live_enabled,
            "live_read_only": bool(live_read_only),
            "mode_label": mode_label,
            "label": label,
        }

    def _live_readiness(self) -> dict:
        if self.live_executor is None:
            return {"enabled": False, "ready": True, "reasons": []}
        try:
            reported = self.live_executor.readiness()
            if not isinstance(reported, dict):
                return {"enabled": True, "ready": False, "reasons": ["live_readiness_malformed"]}
            return {
                "enabled": bool(reported.get("enabled", True)),
                "ready": bool(reported.get("ready", False)),
                "reasons": list(reported.get("reasons", [])),
            }
        except Exception:  # noqa: BLE001 — readiness must fail closed
            return {"enabled": True, "ready": False, "reasons": ["live_readiness_error"]}

    def readiness(self) -> dict:
        """Liveness/readiness split: local config check, no network call."""
        adapter_mode = getattr(self.adapter, "mode", "mock")
        adapter_state: dict = {"ready": True, "mode": adapter_mode, "reasons": []}
        check = getattr(self.adapter, "readiness", None)
        if callable(check):
            try:
                reported = check()
                if isinstance(reported, dict):
                    adapter_state = {
                        "ready": bool(reported.get("ready", False)),
                        "mode": str(reported.get("mode", adapter_mode)),
                        "reasons": list(reported.get("reasons", [])),
                    }
                else:
                    adapter_state = {
                        "ready": False,
                        "mode": adapter_mode,
                        "reasons": ["adapter_readiness_malformed"],
                    }
            except Exception:  # noqa: BLE001 — readiness must fail closed
                adapter_state = {
                    "ready": False,
                    "mode": adapter_mode,
                    "reasons": ["adapter_readiness_error"],
                }
        audit_ready = self.audit_store.ready()
        audit_state = {
            "ready": audit_ready,
            "backend": "sqlite",
            "persistent": not getattr(self.audit_store, "is_memory", True),
            "reasons": [] if audit_ready else ["audit_store_unavailable"],
        }
        live_state = self._live_readiness()
        ready = bool(adapter_state["ready"] and audit_state["ready"] and live_state["ready"])
        return {
            "ready": ready,
            "mode": self.mode_info(),
            "adapter": adapter_state,
            "audit_store": audit_state,
            "live": live_state,
        }

    def live_config(self) -> dict:
        """Public, secret-free live-execution status/caps for config + status."""
        if self.live_executor is None:
            return {"enabled": False}
        try:
            cfg = self.live_executor.public_config()
            if isinstance(cfg, dict):
                caps = cfg.get("caps")
                if isinstance(caps, dict):
                    caps["per_ip_per_minute"] = self.live_rate_limiter.limit
            return cfg
        except Exception:  # noqa: BLE001 — config must never fail open
            return {"enabled": False, "ready": False, "reasons": ["live_config_error"]}

    def sla_payload(self) -> dict:
        return {
            "targets": dict(SLA_TARGETS),
            "retention_days": self.audit_store.retention_days,
            "rate_limits": {
                "pipeline_per_minute_per_ip": self.rate_limiter.limit,
                "live_per_minute_per_ip": self.live_rate_limiter.limit,
            },
            "audit_backend": "sqlite",
            "status_url": "/api/status",
        }

    def config_payload(self) -> dict:
        mode = self.mode_info()
        return {
            "profiles": [
                {"name": name, "description": description}
                for name, description in sorted(config.available_profiles().items())
            ],
            "default_profile": self.default_profile,
            "mode": mode,
            "limits": {
                "max_workers": self.max_workers,
                "request_deadline_sec": self.request_deadline_sec,
                "auth_required": bool(self.auth_token),
            },
            # Public, secret-free catalog metadata for chain/pair badges. Mock
            # prices are placeholders; BSC asset IDs are verified preflight
            # assets. Live swap execution is off unless explicitly configured.
            "catalog": token_catalog.catalog_payload(),
            "audit": {
                "backend": "sqlite",
                "persistent": not getattr(self.audit_store, "is_memory", True),
                "retention_days": self.audit_store.retention_days,
                "lookup_path": "/api/audit/{audit_ref}",
            },
            "sla": self.sla_payload(),
            "live": self.live_config(),
            "verification": {
                "adapter": mode["adapter"],
                "adapter_mode": mode["adapter_mode"],
                "execution_mode": mode["execution_mode"],
                "mode_label": mode["mode_label"],
                "mock_prices": (
                    "offline_placeholder_not_live"
                    if not mode["live_read_only"]
                    else "not_used_live_read_only"
                ),
                "live_execution": bool(mode["live_execution"]),
                "assets": "verified_preflight",
                "dry_quotes": "dry_run_read_only" if mode["live_read_only"] else "dry_run_only",
            },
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

    def _prepare(
        self, raw_input: object, policy: str | None, warn_action: str | None
    ) -> tuple[str | dict, str, str | None]:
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
        return user_input, profile, warn_action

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

    def _execute(
        self,
        prepared: tuple[str | dict, str, str | None],
        *,
        request_id: str | None = None,
    ) -> dict:
        user_input, profile, warn_action = prepared
        request_id = request_id or observability.new_request_id()
        started = time.perf_counter()

        def resolve_warn(_verdict, intent: Intent) -> Intent | None:
            if warn_action == "cancel":
                return None
            if warn_action == "original":
                return intent
            # "sanitize" (or a resolved WARN): safe version unless there is
            # nothing to sanitize.
            sanitized, changes = sanitize_intent(intent)
            return sanitized if changes else intent

        # No action yet means "pause and show the WARN review panel" for every
        # profile (the web UI is human-in-the-loop). Passing an action counts as
        # explicit human approval for strict profiles.
        handler = resolve_warn if warn_action is not None else (lambda _v, _i: None)
        try:
            # Per-request policy context (no process-global mutation, no lock).
            result = run_pipeline(
                user_input,
                llm=self.llm,
                adapter=self.adapter,
                on_warn=handler,
                policy=profile,
                request_id=request_id,
            )
        except Exception as exc:  # noqa: BLE001 — log and re-raise
            observability.log_event(
                "request_failed",
                level="error",
                request_id=request_id,
                profile=profile,
                status="unhandled_error",
                error_type=type(exc).__name__,
                duration_ms=round((time.perf_counter() - started) * 1000, 2),
            )
            raise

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
        mode = self.mode_info()
        mode.update(
            {
                "llm": result.llm_mode,
                "adapter": result.adapter_mode,
                "adapter_mode": result.adapter_mode,
                "execution": result.execution_mode,
                "execution_mode": result.execution_mode,
            }
        )
        payload = {
            "request_id": request_id,
            "mode": mode,
            "profile": profile,
            "final_status": result.final_status,
            "timings_ms": result.timings_ms,
            "pending_warn": pending_warn,
            "warn_review": review,
            "steps": result.steps,
            "audit_md": render_audit(result, fmt="md"),
        }
        observability.log_event(
            "request_complete",
            request_id=request_id,
            profile=profile,
            final_status=result.final_status,
            duration_ms=round((time.perf_counter() - started) * 1000, 2),
        )
        # Everything returned to the browser passes the redaction layer, and
        # the redacted response is what gets persisted as the audit bundle.
        payload = telemetry.redact(payload)
        payload.update(self._persist_run(payload, kind="pipeline"))
        return payload

    def _persist_run(self, payload: dict, *, kind: str = "pipeline") -> dict:
        """Persist the redacted run bundle; never raises to the request path."""
        mode = payload.get("mode") if isinstance(payload.get("mode"), dict) else {}
        try:
            ref = self.audit_store.append_run(
                str(payload.get("request_id") or observability.new_request_id()),
                payload,
                kind=kind,
                decision=payload.get("decision") or payload.get("final_status"),
                final_status=payload.get("final_status"),
                execution_mode=mode.get("execution_mode") or mode.get("execution"),
                mode=mode,
            )
        except Exception:  # noqa: BLE001 — dry-run responses still succeed, flagged as unpersisted
            observability.log_event(
                "audit_persist_failed",
                level="error",
                request_id=payload.get("request_id"),
                kind=kind,
            )
            return {
                "audit_ref": None,
                "audit_sha256": None,
                "audit_entry_hash": None,
                "audit_persisted": False,
            }
        # Expose a 128-bit fingerprint (32 hex) so the response never carries a
        # bare 64-hex string (indistinguishable from a NEAR account id to the
        # central redaction layer). Full digests stay in /api/audit/{ref}.
        return {
            "audit_ref": ref["audit_ref"],
            "audit_sha256": ref["audit_sha256"][:32],
            "audit_entry_hash": ref["audit_entry_hash"][:32],
            "audit_persisted": True,
        }

    def get_audit(self, audit_ref: str) -> dict | None:
        """Look up a stored, redacted audit bundle (hash verified on read)."""
        if not isinstance(audit_ref, str) or not _AUDIT_REF_FULL_RE.match(audit_ref):
            return None
        try:
            return self.audit_store.get_run(audit_ref)
        except AuditStoreError:
            return None

    def status_payload(self) -> dict:
        """Public operational status: modes, readiness, audit stats, SLA targets."""
        ready = self.readiness()
        try:
            stats = self.audit_store.stats()
        except AuditStoreError:
            stats = None
        return {
            "status": "operational" if ready["ready"] else "degraded",
            "ready": ready["ready"],
            "version": self._commit[:12],
            "started_at": datetime.fromtimestamp(self._started_ts, tz=timezone.utc).isoformat(
                timespec="seconds"
            ),
            "uptime_sec": round(max(0.0, time.monotonic() - self._started_mono), 1),
            "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "mode": self.mode_info(),
            "components": {
                "adapter": ready["adapter"],
                "audit_store": ready["audit_store"],
                "live": ready["live"],
                "llm": {
                    "mode": "live" if getattr(self.llm, "is_live", False) else "mock",
                    **(
                        {"quota": self.llm.stats()}
                        if callable(getattr(self.llm, "stats", None))
                        else {}
                    ),
                },
            },
            "audit": stats,
            "live": self.live_config(),
            "sla": self.sla_payload(),
        }

    # ── opt-in live execution endpoints (delegated to LiveExecutor) ───────────

    def _live_dispatch(self, method: str, /, **kwargs) -> dict:
        executor = self.live_executor
        if executor is None or not getattr(executor, "enabled", False):
            return {
                "_http_status": 503,
                "error": "live execution is not enabled on this deployment",
                "code": "LIVE_NOT_ENABLED",
            }
        try:
            return getattr(executor, method)(**kwargs)
        except Exception as exc:  # noqa: BLE001 — map fail-closed executor errors
            code = getattr(exc, "code", None)
            if isinstance(code, str) and code:
                result: dict = {
                    "_http_status": int(getattr(exc, "http_status", 400)),
                    "error": str(getattr(exc, "message", "live request refused")),
                    "code": code,
                }
                retry_after = getattr(exc, "retry_after", None)
                if retry_after:
                    result["_retry_after"] = retry_after
                audit_ref = getattr(exc, "audit_ref", None)
                if isinstance(audit_ref, str) and audit_ref:
                    result["audit_ref"] = audit_ref
                    result["audit_persisted"] = True
                return result
            observability.log_event(
                "live_executor_failed",
                level="error",
                request_id=kwargs.get("request_id"),
                method=method,
                error_type=type(exc).__name__,
            )
            return {
                "_http_status": 503,
                "error": "live execution is temporarily unavailable",
                "code": "LIVE_UNAVAILABLE",
            }

    def live_quote(
        self, payload: dict, *, client_key: str = "", request_id: str | None = None
    ) -> dict:
        preset_id = payload.get("preset_id")
        if preset_id is not None and not isinstance(preset_id, str):
            raise ValueError("preset_id must be a string")
        result = self._live_dispatch(
            "quote", preset_id=preset_id or "", request_id=request_id
        )
        return telemetry.redact(result)

    def live_execute(
        self, payload: dict, *, client_key: str = "", request_id: str | None = None
    ) -> dict:
        quote_id = payload.get("quote_id")
        confirm = payload.get("confirm")
        idempotency_key = payload.get("idempotency_key")
        if not isinstance(quote_id, str) or not quote_id.strip():
            raise ValueError("quote_id is required")
        if confirm is not True:
            raise ValueError("confirm must be true to submit a live swap")
        if idempotency_key is not None and not isinstance(idempotency_key, str):
            raise ValueError("idempotency_key must be a string")
        result = self._live_dispatch(
            "execute",
            quote_id=quote_id.strip(),
            confirm=True,
            idempotency_key=idempotency_key,
            request_id=request_id,
        )
        return telemetry.redact(result)

    def live_status(
        self, *, correlation_id: str = "", idempotency_key: str = ""
    ) -> dict:
        result = self._live_dispatch(
            "status",
            correlation_id=correlation_id,
            idempotency_key=idempotency_key,
        )
        return telemetry.redact(result)

    def run(
        self,
        raw_input: object,
        *,
        policy: str | None = None,
        warn_action: str | None = None,
        request_id: str | None = None,
    ) -> dict:
        """Run one request synchronously under an isolated policy context."""
        return self._execute(
            self._prepare(raw_input, policy, warn_action), request_id=request_id
        )

    def run_bounded(
        self,
        raw_input: object,
        *,
        policy: str | None = None,
        warn_action: str | None = None,
        request_id: str | None = None,
    ) -> dict:
        """Run in the bounded worker pool, failing fast when busy or timed out."""
        prepared = self._prepare(raw_input, policy, warn_action)
        request_id = request_id or observability.new_request_id()
        if self._closed:
            raise WebBusyError("server is shutting down")
        if not self._slots.acquire(blocking=False):
            observability.log_event(
                "request_rejected",
                level="warning",
                request_id=request_id,
                status="busy",
                max_workers=self.max_workers,
            )
            raise WebBusyError("all pipeline workers are busy; retry shortly")
        try:
            future: Future = self._executor.submit(
                self._execute, prepared, request_id=request_id
            )
        except Exception:
            self._slots.release()
            raise
        # Release the slot when the worker actually finishes (even if the HTTP
        # caller already timed out), keeping the bound strict.
        future.add_done_callback(lambda _fut: self._slots.release())
        try:
            return future.result(timeout=self.request_deadline_sec)
        except FutureTimeoutError as exc:
            future.cancel()
            observability.log_event(
                "request_timeout",
                level="warning",
                request_id=request_id,
                status="timeout",
                deadline_ms=round(self.request_deadline_sec * 1000, 2),
            )
            raise WebTimeoutError(
                f"request exceeded the {self.request_deadline_sec:g}s deadline"
            ) from exc


PAGE_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Trivium — 3-Agent Privacy MVP</title>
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
  #mode-banner.live { background:#062b22; color:#a7f3d0; border-color:#10b981; }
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
  <h1>Trivium — 3-Agent Privacy MVP</h1>
  <div class="sub">Planner → Firewall → Validator · BNB Chain / BSC supported · zero-key deterministic mock by default · redacted trace &amp; audit</div>
  <div id="mode-banner" role="status">Loading mode…</div>
</header>
<main>
  <section class="card">
    <label for="input">Swap request (natural language, or a JSON intent payload)</label>
    <textarea id="input" spellcheck="false">Swap 100 USDT (BSC) to BNB (BSC) privately</textarea>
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
    const modeLabel = mode.mode_label || (
      mode.adapter_mode === "agent_api_dry_run" ? "LIVE READ-ONLY" : "MOCK"
    );
    return modeLabel + " · DRY-RUN ONLY · execution=" + (mode.execution_mode || mode.execution) +
      " · LLM=" + mode.llm + " · adapter=" + (mode.adapter_mode || mode.adapter);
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
      el("mode-banner").classList.toggle("live", Boolean(cfg.mode.live_read_only));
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
    el("mode-banner").classList.toggle("live", Boolean(data.mode.live_read_only));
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
    server_version = "PrivacyIntentsMVP/1.1"

    def log_message(self, fmt, *args):  # noqa: A002 — silence default request logging
        return

    @property
    def app(self) -> WebApp:
        return self.server.app  # type: ignore[attr-defined]

    def _send(
        self,
        status: int,
        body: bytes,
        content_type: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if getattr(self, "_request_id", ""):
            self.send_header("X-Request-Id", self._request_id)
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
            "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def _send_json(
        self,
        status: int,
        payload: dict,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", extra_headers)

    def _authorized(self) -> bool:
        token = self.app.auth_token
        if not token:
            return True
        provided = ""
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            provided = auth[7:].strip()
        if not provided:
            provided = (self.headers.get("X-API-Token") or "").strip()
        return bool(provided) and hmac.compare_digest(provided, token)

    def _require_auth(self) -> bool:
        if self._authorized():
            return True
        observability.log_event(
            "request_rejected",
            level="warning",
            request_id=self._request_id,
            status="unauthorized",
            path=urlsplit(self.path).path,
        )
        self._send_json(
            401,
            {"error": "unauthorized"},
            {"WWW-Authenticate": 'Bearer realm="privacy-intents-mvp"'},
        )
        return False

    def do_GET(self) -> None:  # noqa: N802 — http.server naming
        self._request_id = observability.new_request_id()
        started = time.perf_counter()
        path = urlsplit(self.path).path
        status = 404
        try:
            if path == "/":
                status = 200
                self._send(200, PAGE_HTML.encode("utf-8"), "text/html; charset=utf-8")
            elif path == "/api/config":
                if not self._require_auth():
                    return
                status = 200
                self._send_json(200, self.app.config_payload())
            elif path in ("/healthz", "/livez"):
                status = 200
                self._send_json(200, {"ok": True})
            elif path == "/readyz":
                ready = self.app.readiness()
                status = 200 if ready["ready"] else 503
                self._send_json(status, ready)
            elif path == "/api/status":
                status = 200
                self._send_json(200, self.app.status_payload())
            elif path.startswith("/api/audit/"):
                if not self._require_auth():
                    return
                audit_ref = path[len("/api/audit/"):]
                record = self.app.get_audit(audit_ref)
                if record is None:
                    status = 404
                    self._send_json(404, {"error": "audit record not found"})
                else:
                    status = 200
                    self._send_json(200, record)
            elif path == "/api/live/status":
                if not self._require_auth():
                    return
                query = parse_qs(urlsplit(self.path).query)
                correlation_id = (query.get("correlation_id") or [""])[0]
                idempotency_key = (query.get("idempotency_key") or [""])[0]
                result = self.app.live_status(
                    correlation_id=correlation_id,
                    idempotency_key=idempotency_key,
                )
                status = int(result.pop("_http_status", 200))
                self._send_json(status, result)
            else:
                self._send_json(404, {"error": "not found"})
        except Exception:  # noqa: BLE001 — never leak internals to the browser
            if status == 404:
                status = 500
                self._send_json(500, {"error": "internal error"})
        finally:
            observability.log_event(
                "http_request",
                request_id=self._request_id,
                method="GET",
                path=path,
                status=status,
                duration_ms=round((time.perf_counter() - started) * 1000, 2),
            )

    def _read_json_body(self) -> dict:
        """Parse the JSON request body or raise _HttpReject (status + safe error)."""
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            raise _HttpReject(415, "Content-Type must be application/json")
        try:
            length = int(self.headers.get("Content-Length") or "")
        except ValueError as exc:
            raise _HttpReject(400, "Content-Length is required") from exc
        if length <= 0:
            raise _HttpReject(400, "request body is required")
        if length > MAX_BODY_BYTES:
            raise _HttpReject(413, "request body is too large")
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise _HttpReject(400, "request body must be valid JSON") from exc
        if not isinstance(payload, dict):
            raise _HttpReject(400, "request body must be a JSON object")
        return payload

    def do_POST(self) -> None:  # noqa: N802 — http.server naming
        self._request_id = observability.new_request_id()
        started = time.perf_counter()
        path = urlsplit(self.path).path
        status = 404

        def finish() -> None:
            observability.log_event(
                "http_request",
                request_id=self._request_id,
                method="POST",
                path=path,
                status=status,
                duration_ms=round((time.perf_counter() - started) * 1000, 2),
            )

        if path not in ("/api/run", "/api/live/quote", "/api/live/execute"):
            self._send_json(404, {"error": "not found"})
            finish()
            return

        client_key = (self.client_address[0] if self.client_address else "unknown") or "unknown"
        limiter = (
            self.app.live_rate_limiter
            if path.startswith("/api/live/")
            else self.app.rate_limiter
        )
        retry_after = limiter.check(client_key)
        if retry_after > 0:
            status = 429
            observability.log_event(
                "request_rejected",
                level="warning",
                request_id=self._request_id,
                status="rate_limited",
                client=client_key,
            )
            self._send_json(
                429,
                {"error": "rate limit exceeded", "code": "RATE_LIMITED"},
                {"Retry-After": str(int(math.ceil(retry_after)))},
            )
            finish()
            return

        if not self._require_auth():
            status = 401
            finish()
            return

        try:
            try:
                payload = self._read_json_body()
            except _HttpReject as exc:
                status = exc.status
                self._send_json(exc.status, {"error": exc.message, "code": exc.code}, exc.headers)
                return
            try:
                if path == "/api/run":
                    result = self.app.run_bounded(
                        payload.get("input"),
                        policy=payload.get("policy"),
                        warn_action=payload.get("warn_action"),
                        request_id=self._request_id,
                    )
                    status = 200
                elif path == "/api/live/quote":
                    result = self.app.live_quote(
                        payload, client_key=client_key, request_id=self._request_id
                    )
                    status = int(result.pop("_http_status", 200))
                else:
                    result = self.app.live_execute(
                        payload, client_key=client_key, request_id=self._request_id
                    )
                    status = int(result.pop("_http_status", 200))
            except ValueError as exc:
                status = 400
                self._send_json(400, {"error": telemetry.redact_text(str(exc))})
                return
            except WebBusyError as exc:
                status = 503
                self._send_json(503, {"error": str(exc)}, {"Retry-After": "1"})
                return
            except WebTimeoutError as exc:
                status = 504
                self._send_json(504, {"error": str(exc)})
                return
            except Exception:  # noqa: BLE001 — never leak internals to the browser
                status = 500
                self._send_json(500, {"error": "internal error while processing the request"})
                return
            extra = {}
            retry_after_header = result.pop("_retry_after", None) if isinstance(result, dict) else None
            if retry_after_header:
                extra["Retry-After"] = str(retry_after_header)
            self._send_json(status, result, extra or None)
        finally:
            finish()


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
        "--mock",
        action="store_true",
        help="force deterministic mock mode (default for CI/evals/tests; overrides MVP_MODE)",
    )
    parser.add_argument(
        "--agent-api",
        action="store_true",
        help="production live read-only mode: Agent API dry-quote adapter "
        "(requires NEAR_INTENTS_AGENT_API_KEY + AGENT_ID; fails closed if missing)",
    )
    parser.add_argument(
        "--max-workers",
        type=int,
        default=DEFAULT_MAX_WORKERS,
        help=f"bounded pipeline worker pool size (default: {DEFAULT_MAX_WORKERS})",
    )
    parser.add_argument(
        "--request-deadline",
        type=float,
        default=DEFAULT_REQUEST_DEADLINE_SEC,
        help=f"server-side pipeline deadline in seconds (default: {DEFAULT_REQUEST_DEADLINE_SEC:g})",
    )
    parser.add_argument(
        "--rate-limit",
        type=int,
        default=DEFAULT_RATE_LIMIT_PER_MINUTE,
        help=f"requests per minute per client IP (default: {DEFAULT_RATE_LIMIT_PER_MINUTE})",
    )
    parser.add_argument(
        "--live-rate-limit",
        type=int,
        default=DEFAULT_LIVE_RATE_LIMIT_PER_MINUTE,
        help=f"live quote/execute requests per minute per client IP "
        f"(default: {DEFAULT_LIVE_RATE_LIMIT_PER_MINUTE})",
    )
    parser.add_argument(
        "--audit-db",
        default=None,
        help=f"SQLite audit store path (or MVP_AUDIT_DB; default: {DEFAULT_AUDIT_DB})",
    )
    parser.add_argument(
        "--auth-token",
        default=None,
        help="bearer token required for /api/config, /api/run, /api/audit and live "
        "endpoints (or MVP_WEB_AUTH_TOKEN); required when binding off-loopback",
    )
    args = parser.parse_args()

    auth_token = args.auth_token if args.auth_token is not None else os.environ.get("MVP_WEB_AUTH_TOKEN", "")
    try:
        auth_token = validate_bind_security(args.host, auth_token)
        web_mode = resolve_web_mode(mock=args.mock, agent_api=args.agent_api)
        adapter = build_web_adapter(web_mode)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
    except Exception as exc:  # noqa: BLE001 — startup config must fail closed
        print(f"Failed to initialize backend adapter: {type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(2)

    if web_mode == WEB_MODE_LIVE:
        check = getattr(adapter, "readiness", None)
        ready_state = check() if callable(check) else {"ready": False, "reasons": ["adapter_readiness_unavailable"]}
        if not isinstance(ready_state, dict) or not ready_state.get("ready"):
            reasons = (
                ", ".join(str(reason) for reason in ready_state.get("reasons", []))
                if isinstance(ready_state, dict)
                else "adapter_readiness_malformed"
            )
            print(
                "Live read-only mode FAILED CLOSED: /readyz would return 503 "
                f"({reasons or 'adapter not ready'}). Set NEAR_INTENTS_AGENT_API_KEY and "
                "AGENT_ID in .env (dry-run only; no grant token is needed) or run with "
                "--mock for deterministic CI mode.",
                file=sys.stderr,
            )
            sys.exit(2)

    audit_db = (
        args.audit_db
        if args.audit_db is not None
        else os.environ.get("MVP_AUDIT_DB", DEFAULT_AUDIT_DB)
    )
    audit_db = (audit_db or DEFAULT_AUDIT_DB).strip()
    if audit_db != ":memory:" and not os.path.isabs(audit_db):
        audit_db = os.path.join(os.path.dirname(os.path.abspath(__file__)), audit_db)
    try:
        retention_days = _env_positive_int("MVP_AUDIT_RETENTION_DAYS", DEFAULT_RETENTION_DAYS)
        audit_store = AuditStore(audit_db, retention_days=retention_days)
        purged = audit_store.purge()
    except (ValueError, AuditStoreError) as exc:
        print(f"Audit store FAILED CLOSED: {exc}", file=sys.stderr)
        sys.exit(2)

    try:
        live_executor = LiveExecutor.from_env(audit_store=audit_store)
    except ValueError as exc:
        print(f"Live execution FAILED CLOSED: {exc}", file=sys.stderr)
        audit_store.close()
        sys.exit(2)
    if live_executor.enabled:
        if web_mode != WEB_MODE_LIVE:
            print(
                "Live execution FAILED CLOSED: MVP_EXECUTION_MODE=live requires "
                "MVP_MODE=live (the Agent API adapter) so dry quotes and live swaps "
                "use the same verified assets. Set MVP_MODE=live or unset "
                "MVP_EXECUTION_MODE.",
                file=sys.stderr,
            )
            audit_store.close()
            sys.exit(2)
        live_state = live_executor.readiness()
        if not live_state.get("ready"):
            reasons = ", ".join(str(reason) for reason in live_state.get("reasons", []))
            print(
                "Live execution FAILED CLOSED: /readyz would return 503 "
                f"({reasons or 'live executor not ready'}). Set NEAR_INTENTS_AGENT_API_KEY, "
                "AGENT_ID, AGENT_GRANT_TOKEN and a persistent MVP_AUDIT_DB, or unset "
                "MVP_EXECUTION_MODE for dry-run only.",
                file=sys.stderr,
            )
            audit_store.close()
            sys.exit(2)

    try:
        app = WebApp(
            adapter=adapter,
            default_profile=args.policy,
            max_workers=args.max_workers,
            request_deadline_sec=args.request_deadline,
            rate_limit_per_minute=args.rate_limit,
            live_rate_limit_per_minute=args.live_rate_limit,
            auth_token=auth_token,
            audit_store=audit_store,
            audit_retention_days=retention_days,
            live_executor=live_executor,
        )
    except Exception as exc:  # noqa: BLE001 — startup config must fail closed
        print(f"Failed to initialize web app: {type(exc).__name__}: {exc}", file=sys.stderr)
        audit_store.close()
        sys.exit(2)
    server = make_server(args.host, args.port, app)
    mode = app.mode_info()
    print(
        f"Serving http://{args.host}:{args.port} · mode={mode['mode_label']} · LLM={mode['llm']} · "
        f"adapter_mode={mode['adapter_mode']} · execution_mode={mode['execution_mode']} · "
        f"audit_db={audit_db} (retention {retention_days}d, purged {purged}) · "
        f"live={'on (capped demo)' if live_executor.enabled else 'off (dry-run only)'} · "
        f"max_workers={app.max_workers} · deadline={app.request_deadline_sec:g}s · "
        f"auth={'on' if app.auth_token else 'off (loopback only)'}"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    finally:
        server.server_close()
        app.close()
        audit_store.close()


if __name__ == "__main__":
    main()
