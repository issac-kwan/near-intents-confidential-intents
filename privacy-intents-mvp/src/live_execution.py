"""Opt-in, capped live confidential-swap demo executor (fail closed).

This module is the ONLY place in the Python MVP that can move real funds. It is
strictly opt-in (``MVP_EXECUTION_MODE=live``) and fails closed:

- Exactly one allowlisted preset exists: ``0.1 USDC (Base) -> USDT (BSC)`` on
  the agent's confidential balance (``confidential: true`` is hard-coded and the
  outbound body whitelist has no ``dry`` or ``notes`` field for live calls).
- Server-side caps are enforced from the persistent ``live_actions`` journal:
  per-transaction notional, rolling UTC-day USD budget, rolling hourly action
  count, and a single-flight wallet lock (``wallet_busy`` = 409).
- The write-ahead ``live_actions`` row (idempotency key + canonical body hash)
  is committed BEFORE the live swap is dispatched. A replay never re-sends a
  live swap blindly: it resolves the original operation through
  ``GET /v1/agents/{id}/operations?idempotency_key=...`` and/or
  ``GET /v1/status?correlation_id=...``.
- A lost/uncertain response becomes ``UNCERTAIN`` (HTTP 202) and is resolved by
  polling the status endpoint; it is never treated as a failure to resend.
- Dry quotes (``dry: true``) are read-only and use only ``X-API-Key`` (never
  the grant token). Live swaps use ``X-API-Key`` + ``X-Grant-Token`` +
  ``Idempotency-Key``. Secrets are never returned, logged or persisted.

When disabled (the default), ``readiness()`` is ready and every mutating method
raises ``LiveExecutionError(code="live_not_enabled")``.
"""
from __future__ import annotations

import json
import math
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Callable
from urllib.parse import quote as urlquote

from src import observability, telemetry
from src.audit_store import AuditStore, AuditStoreError
from src.safe_http import (
    MAX_RESPONSE_BYTES,
    ResponseTooLarge,
    UrllibTransport,
    validate_http_url,
)
from src.token_catalog import resolve_asset

DEFAULT_BASE_URL = "https://api.agentsonintents.com"
DEFAULT_PRESET_ID = "usdc_base_to_usdt_bsc"
DEFAULT_MAX_TX_USD = 0.1
DEFAULT_DAILY_BUDGET_USD = 1.0
DEFAULT_MAX_ACTIONS_PER_HOUR = 5
DEFAULT_QUOTE_TTL_SEC = 120.0
DEFAULT_TIMEOUT_SEC = 15.0

# The ONLY keys a live swap body may contain (no dry, no notes, no extras).
LIVE_SWAP_FIELDS = ("origin_asset", "destination_asset", "amount", "confidential")
# The dry-quote body adds only the read-only ``dry`` flag.
DRY_SWAP_FIELDS = ("origin_asset", "destination_asset", "amount", "confidential", "dry")

UPSTREAM_STATUSES = frozenset(
    {
        "PENDING_SIGNATURE",
        "QUEUED",
        "PENDING_APPROVAL",
        "PENDING_DEPOSIT",
        "PROCESSING",
        "SUCCESS",
        "REFUNDED",
        "FAILED",
        "UNCERTAIN",
        "NEEDS_REVIEW",
    }
)
TERMINAL_UPSTREAM = frozenset({"SUCCESS", "REFUNDED", "FAILED"})

_LOCAL_STATUS_BY_UPSTREAM = {
    "PENDING_SIGNATURE": "PENDING",
    "QUEUED": "SUBMITTED",
    "PENDING_APPROVAL": "PENDING_APPROVAL",
    "PENDING_DEPOSIT": "PENDING",
    "PROCESSING": "SUBMITTED",
    "SUCCESS": "SUCCEEDED",
    "REFUNDED": "REFUNDED",
    "FAILED": "FAILED",
    "UNCERTAIN": "UNCERTAIN",
    "NEEDS_REVIEW": "NEEDS_REVIEW",
}

_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_IDEM_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
_CORRELATION_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_CODE_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
_ATOMIC_RE = re.compile(r"^[0-9]{1,80}$")


class LiveExecutionError(RuntimeError):
    """Fail-closed live-execution error with a stable public code."""

    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 400,
        *,
        retry_after: float | None = None,
        audit_ref: str | None = None,
    ):
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.http_status = int(http_status)
        self.retry_after = retry_after
        self.audit_ref = audit_ref


class _TransportFailure(Exception):
    """Internal marker: transport failed/timed out/malformed (outcome unknown)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _safe_code(value: object, default: str = "") -> str:
    if not isinstance(value, str):
        return default
    text = value.strip()
    return text if _CODE_RE.match(text) else default


def _utc_iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="seconds")


def _parse_iso_ts(value: object) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def _atomic_from_human(amount: str, decimals: int) -> str:
    try:
        value = Decimal(str(amount))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("preset amount is not a valid decimal") from exc
    if not value.is_finite() or value <= 0:
        raise ValueError("preset amount must be positive")
    scaled = value.scaleb(decimals)
    if scaled != scaled.to_integral_value():
        raise ValueError("preset amount has more decimals than the token supports")
    atomic = int(scaled)
    if atomic <= 0:
        raise ValueError("preset amount rounds to zero atomic units")
    return str(atomic)


def _human_from_atomic(atomic: int, decimals: int) -> str:
    value = Decimal(atomic) / (Decimal(10) ** decimals)
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def _display_amount(atomic: int, decimals: int) -> str:
    """Privacy-rounded 2-decimal display amount (never an identifying amount)."""
    value = Decimal(atomic) / (Decimal(10) ** decimals)
    rounded = value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return f"{rounded:.2f}"


def _parse_atomic(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError(f"{field} is not an atomic integer")
    text = str(value).strip()
    if not _ATOMIC_RE.match(text):
        raise ValueError(f"{field} is not a canonical atomic integer")
    return int(text)


def _parse_usd(value: object, field: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError(f"{field} is not a USD amount")
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"{field} is not a USD amount") from exc
    if not parsed.is_finite() or parsed < 0:
        raise ValueError(f"{field} must be a non-negative finite USD amount")
    return parsed


def _parse_fee_bps(fee: object) -> int:
    if fee is None:
        return 0
    if not isinstance(fee, dict):
        raise ValueError("fee is malformed")
    percent = fee.get("percent")
    if isinstance(percent, bool) or not isinstance(percent, (str, int, float)):
        raise ValueError("fee.percent is malformed")
    try:
        value = Decimal(str(percent))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("fee.percent is not numeric") from exc
    if not value.is_finite() or value < 0 or value > Decimal("100"):
        raise ValueError("fee.percent is out of range")
    return int((value * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _env_positive_float(name: str, default: float) -> float:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return float(default)
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive number") from exc
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a positive number")
    return value


def _env_positive_int(name: str, default: int) -> int:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return int(default)
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive integer") from exc
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


class LiveExecutor:
    """Single-preset, capped, idempotent live swap executor (opt-in)."""

    def __init__(
        self,
        *,
        audit_store: AuditStore | None = None,
        api_key: str | None = None,
        grant_token: str | None = None,
        agent_id: str | None = None,
        base_url: str | None = None,
        transport: Any | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
        enabled: bool | None = None,
        kill_switch: bool | None = None,
        max_tx_usd: float = DEFAULT_MAX_TX_USD,
        daily_budget_usd: float = DEFAULT_DAILY_BUDGET_USD,
        max_actions_per_hour: int = DEFAULT_MAX_ACTIONS_PER_HOUR,
        quote_ttl_sec: float = DEFAULT_QUOTE_TTL_SEC,
        clock: Callable[[], float] | None = None,
        sleep: Callable[[float], None] | None = None,
    ):
        self.api_key = (
            api_key
            if api_key is not None
            else os.environ.get("NEAR_INTENTS_AGENT_API_KEY", "")
        ).strip()
        self.grant_token = (
            grant_token
            if grant_token is not None
            else os.environ.get("AGENT_GRANT_TOKEN", "")
        ).strip()
        self.agent_id = (
            agent_id if agent_id is not None else os.environ.get("AGENT_ID", "")
        ).strip()
        raw_base = (
            base_url
            if base_url is not None
            else os.environ.get("NEAR_INTENTS_AGENT_API_URL", DEFAULT_BASE_URL)
        )
        try:
            self.base_url = validate_http_url(
                raw_base or DEFAULT_BASE_URL, allow_path=False, label="Agent API base URL"
            )
        except ValueError as exc:
            raise ValueError(str(exc)) from exc

        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be a positive number of seconds")
        for label, value in (
            ("max_tx_usd", max_tx_usd),
            ("daily_budget_usd", daily_budget_usd),
            ("quote_ttl_sec", quote_ttl_sec),
        ):
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
                or value <= 0
            ):
                raise ValueError(f"{label} must be a positive number")
        if (
            isinstance(max_actions_per_hour, bool)
            or not isinstance(max_actions_per_hour, int)
            or max_actions_per_hour <= 0
        ):
            raise ValueError("max_actions_per_hour must be a positive integer")

        if enabled is None:
            raw_mode = (os.environ.get("MVP_EXECUTION_MODE") or "dry_run_only").strip().lower()
            if raw_mode not in ("", "dry_run_only", "dry-run-only", "dry_run", "live"):
                raise ValueError("MVP_EXECUTION_MODE must be 'dry_run_only' or 'live'")
            opt_in = raw_mode == "live"
        else:
            opt_in = bool(enabled)
        if kill_switch is None:
            raw_kill = (os.environ.get("MVP_LIVE_SWAP_ENABLED") or "1").strip().lower()
            kill = raw_kill in ("0", "false", "off", "no")
        else:
            kill = bool(kill_switch)

        self.audit_store = audit_store
        self.transport = transport or UrllibTransport()
        self.timeout = float(timeout)
        self.kill_switch = kill
        # Enabled requires BOTH explicit opt-in and the kill switch not engaged.
        self.enabled = bool(opt_in and not kill)
        self.max_tx_usd = float(max_tx_usd)
        self.daily_budget_usd = float(daily_budget_usd)
        self.max_actions_per_hour = int(max_actions_per_hour)
        self.quote_ttl_sec = float(quote_ttl_sec)
        self._clock = clock or time.time
        self._sleep = sleep or time.sleep

        origin = resolve_asset("USDC", "base")
        destination = resolve_asset("USDT", "bsc")
        amount = "0.1"
        atomic = _atomic_from_human(amount, origin.decimals)
        self._preset = {
            "id": DEFAULT_PRESET_ID,
            "from_symbol": origin.symbol,
            "from_chain": origin.chain,
            "to_symbol": destination.symbol,
            "to_chain": destination.chain,
            "from_label": f"{origin.symbol} (Base)",
            "to_label": f"{destination.symbol} (BSC)",
            "amount_in": amount,
            "atomic_amount": atomic,
            "label": f"{amount} {origin.symbol} (Base) \u2192 {destination.symbol} (BSC)",
            "origin_asset": origin.asset_id,
            "destination_asset": destination.asset_id,
            "destination_decimals": destination.decimals,
        }
        self._live_body = {
            "origin_asset": self._preset["origin_asset"],
            "destination_asset": self._preset["destination_asset"],
            "amount": atomic,
            "confidential": True,
        }
        if tuple(self._live_body) != LIVE_SWAP_FIELDS:
            raise ValueError("live swap body violated the whitelist")
        self._dry_body = {**self._live_body, "dry": True}
        if tuple(self._dry_body) != DRY_SWAP_FIELDS:
            raise ValueError("dry swap body violated the whitelist")

        self._wallet_lock = threading.Lock()
        self._quotes_lock = threading.Lock()
        self._quotes: dict[str, dict] = {}

    # ── construction / readiness / public config ──────────────────────────────

    @classmethod
    def from_env(cls, *, audit_store: AuditStore, **kwargs: Any) -> "LiveExecutor":
        """Build from environment; malformed env raises ValueError (fail closed)."""
        max_tx_usd = _env_positive_float("MVP_LIVE_MAX_TX_USD", DEFAULT_MAX_TX_USD)
        daily_budget_usd = _env_positive_float(
            "MVP_LIVE_DAILY_BUDGET_USD", DEFAULT_DAILY_BUDGET_USD
        )
        max_actions_per_hour = _env_positive_int(
            "MVP_LIVE_MAX_ACTIONS_PER_HOUR", DEFAULT_MAX_ACTIONS_PER_HOUR
        )
        quote_ttl_sec = _env_positive_float(
            "MVP_LIVE_QUOTE_TTL_SEC", DEFAULT_QUOTE_TTL_SEC
        )
        return cls(
            audit_store=audit_store,
            max_tx_usd=max_tx_usd,
            daily_budget_usd=daily_budget_usd,
            max_actions_per_hour=max_actions_per_hour,
            quote_ttl_sec=quote_ttl_sec,
            **kwargs,
        )

    def _config_reasons(self) -> list[str]:
        if not self.enabled:
            return []
        reasons: list[str] = []
        if not self.api_key:
            reasons.append("api_key_missing")
        if not self.grant_token:
            reasons.append("grant_token_missing")
        if not self.agent_id:
            reasons.append("agent_id_missing")
        elif not _AGENT_ID_RE.match(self.agent_id):
            reasons.append("agent_id_malformed")
        if self.audit_store is None:
            reasons.append("audit_store_missing")
        else:
            if getattr(self.audit_store, "is_memory", False):
                reasons.append("audit_store_not_persistent")
            if not self.audit_store.ready():
                reasons.append("audit_store_unavailable")
        return reasons

    def readiness(self) -> dict:
        """Local configuration readiness (no network call, no secrets)."""
        reasons = self._config_reasons()
        ready = (not self.enabled) or not reasons
        return {"enabled": self.enabled, "ready": bool(ready), "reasons": reasons}

    def _caps_public(self) -> dict:
        return {
            "per_tx_usd": self.max_tx_usd,
            "daily_usd": self.daily_budget_usd,
            "max_actions_per_hour": self.max_actions_per_hour,
            "wallet_single_flight": True,
            "confidential": True,
        }

    def _preset_public(self) -> dict:
        return {
            "id": self._preset["id"],
            "label": self._preset["label"],
            "from": self._preset["from_label"],
            "to": self._preset["to_label"],
            "amount_in": self._preset["amount_in"],
            "confidential": True,
        }

    def _budget_state(self, now: float) -> dict:
        if self.audit_store is None:
            raise AuditStoreError("audit store is not configured")
        day_start = datetime.fromtimestamp(now, tz=timezone.utc).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        day_start_ts = day_start.timestamp()
        reset_ts = (day_start + timedelta(days=1)).timestamp()
        hour_cutoff = now - 3600.0
        since = min(day_start_ts, hour_cutoff)
        actions = self.audit_store.list_live_actions_since(since)
        daily_spent = Decimal("0")
        hourly = 0
        for action in actions:
            if action.get("status") == "REFUSED":
                continue
            try:
                created = float(action.get("created_ts"))
            except (TypeError, ValueError):
                continue
            if created >= day_start_ts:
                try:
                    daily_spent += Decimal(str(action.get("notional_usd", 0)))
                except (InvalidOperation, ValueError):
                    pass
            if created >= hour_cutoff:
                hourly += 1
        daily_limit = Decimal(str(self.daily_budget_usd))
        return {
            "daily_limit": daily_limit,
            "daily_spent": daily_spent,
            "daily_remaining": max(Decimal("0"), daily_limit - daily_spent),
            "actions_last_hour": hourly,
            "actions_remaining": max(0, self.max_actions_per_hour - hourly),
            "resets_at": _utc_iso(reset_ts),
        }

    @staticmethod
    def _budget_public(state: dict) -> dict:
        return {
            "daily_limit_usd": float(state["daily_limit"]),
            "daily_spent_usd": round(float(state["daily_spent"]), 6),
            "daily_remaining_usd": round(float(state["daily_remaining"]), 6),
            "actions_last_hour": int(state["actions_last_hour"]),
            "actions_remaining_hour": int(state["actions_remaining"]),
            "max_actions_per_hour": None,  # filled by caller
            "resets_at": state["resets_at"],
        }

    def _budget_public_for_config(self, state: dict) -> dict:
        out = self._budget_public(state)
        out["max_actions_per_hour"] = self.max_actions_per_hour
        return out

    def public_config(self) -> dict:
        """Secret-free public status/caps/preset/budget (never includes IDs/keys)."""
        readiness = self.readiness()
        reasons = list(readiness["reasons"])
        budget = None
        try:
            if self.audit_store is not None and self.audit_store.ready():
                budget = self._budget_public_for_config(self._budget_state(self._clock()))
        except AuditStoreError:
            if "audit_store_unavailable" not in reasons and self.enabled:
                reasons.append("audit_store_unavailable")
        return {
            "enabled": self.enabled,
            "ready": bool(
                self.enabled
                and readiness["ready"]
                and "audit_store_unavailable" not in reasons
            ),
            "mode": "live" if self.enabled else "disabled",
            "kill_switch": self.kill_switch,
            "confidential": True,
            "preset": self._preset_public(),
            "caps": self._caps_public(),
            "budget": budget,
            "quote_ttl_sec": self.quote_ttl_sec,
            "reasons": reasons,
        }

    # ── guards / helpers ──────────────────────────────────────────────────────

    def _require_ready(self) -> None:
        if not self.enabled:
            raise LiveExecutionError(
                "live_not_enabled",
                "live execution is not enabled on this deployment",
                503,
            )
        reasons = self._config_reasons()
        if reasons:
            raise LiveExecutionError(
                "live_not_ready",
                "live execution is not ready: " + ", ".join(reasons),
                503,
            )

    def _agent_path(self, suffix: str) -> str:
        return f"/v1/agents/{urlquote(self.agent_id, safe='')}/{suffix}"

    def _request(
        self,
        method: str,
        path: str,
        *,
        headers: dict[str, str],
        body: dict | None = None,
    ) -> tuple[int, object, bool]:
        payload = (
            json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            if body is not None
            else None
        )
        url = self.base_url + path
        try:
            status, raw = self.transport.request(
                method, url, headers, payload, self.timeout
            )
        except ResponseTooLarge as exc:
            raise _TransportFailure("response_too_large") from exc
        except Exception as exc:  # noqa: BLE001 — fail closed, never leak raw detail
            raise _TransportFailure(type(exc).__name__) from exc
        if len(raw) > MAX_RESPONSE_BYTES:
            raise _TransportFailure("response_too_large")
        text = raw.decode("utf-8", errors="replace").strip()
        if not text:
            return int(status), None, True
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return int(status), None, False
        return int(status), data, True

    @staticmethod
    def _parse_error_document(data: object) -> dict:
        code = "upstream_error"
        detail = ""
        retryable = False
        available_at: str | None = None
        if isinstance(data, dict):
            errors = data.get("errors")
            if isinstance(errors, list) and errors and isinstance(errors[0], dict):
                entry = errors[0]
                code = _safe_code(entry.get("code"), "upstream_error")
                raw_detail = entry.get("detail") or entry.get("title") or ""
                if isinstance(raw_detail, str) and raw_detail.strip():
                    detail = telemetry.redact_text(raw_detail.strip())[:240]
                meta = entry.get("meta") if isinstance(entry.get("meta"), dict) else {}
                retryable = bool(meta.get("retryable")) if isinstance(meta.get("retryable"), bool) else False
                if isinstance(meta.get("available_at"), str):
                    available_at = meta["available_at"]
            else:
                fallback_code = _safe_code(data.get("code") or data.get("error"))
                if fallback_code:
                    code = fallback_code
                raw_detail = data.get("detail") or data.get("message") or ""
                if isinstance(raw_detail, str) and raw_detail.strip():
                    detail = telemetry.redact_text(raw_detail.strip())[:240]
        return {
            "code": code,
            "detail": detail,
            "retryable": retryable,
            "available_at": available_at,
        }

    def _retry_after(self, available_at: object, *, retryable: bool) -> float | None:
        if isinstance(available_at, str):
            ts = _parse_iso_ts(available_at)
            if ts is not None:
                return float(max(1, int(math.ceil(ts - self._clock()))))
        return 1.0 if retryable else None

    @staticmethod
    def _normalize_warnings(raw: object) -> list[dict]:
        if not isinstance(raw, list):
            raise ValueError("warnings is not a list")
        normalized: list[dict] = []
        for item in raw:
            if not isinstance(item, dict):
                raise ValueError("warning entry is malformed")
            code = _safe_code(item.get("code"))
            if not code:
                raise ValueError("warning entry is missing a code")
            detail_raw = item.get("detail")
            detail = (
                telemetry.redact_text(detail_raw.strip())[:240]
                if isinstance(detail_raw, str) and detail_raw.strip()
                else ""
            )
            entry: dict[str, Any] = {"code": code, "detail": detail}
            if isinstance(item.get("available_at"), str):
                entry["available_at"] = item["available_at"][:64]
            normalized.append(entry)
        return normalized

    @staticmethod
    def _upstream_status_value(data: object) -> tuple[str, str]:
        if not isinstance(data, dict):
            raise ValueError("status response is not an object")
        corr = data.get("correlation_id")
        status = data.get("status")
        if not isinstance(corr, str) or not _CORRELATION_RE.match(corr):
            raise ValueError("status response has a malformed correlation_id")
        if not isinstance(status, str) or status not in UPSTREAM_STATUSES:
            raise ValueError("status response has an unknown status")
        return corr, status

    # ── dry quote ─────────────────────────────────────────────────────────────

    def quote(self, preset_id: str = "", request_id: str | None = None) -> dict:
        """Read-only dry quote for the single allowlisted preset."""
        self._require_ready()
        chosen = (preset_id or DEFAULT_PRESET_ID).strip() if isinstance(preset_id, str) else preset_id
        if chosen != self._preset["id"]:
            raise LiveExecutionError(
                "live_preset_unknown",
                "only the allowlisted demo preset is available",
                400,
            )
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-API-Key": self.api_key,
        }
        path = self._agent_path("swap")
        try:
            status, data, valid = self._request(
                "POST", path, headers=headers, body=self._dry_body
            )
        except _TransportFailure as exc:
            observability.log_event(
                "live_quote_failed",
                level="error",
                request_id=request_id,
                reason=exc.reason,
            )
            raise LiveExecutionError(
                "live_quote_unavailable",
                "the quote service is temporarily unavailable",
                502,
                retry_after=1,
            ) from exc
        if status != 200:
            parsed = self._parse_error_document(data)
            obs_code = parsed["code"] if parsed["code"] != "upstream_error" else "upstream_error"
            observability.log_event(
                "live_quote_refused",
                level="warning",
                request_id=request_id,
                upstream_status=status,
                code=obs_code,
            )
            http_status = 400 if status == 400 else 409 if status in (403, 409, 410) else 429 if status == 429 else 502
            raise LiveExecutionError(
                "live_quote_refused",
                parsed["detail"] or f"quote refused by upstream (HTTP {status})",
                http_status,
                retry_after=self._retry_after(parsed["available_at"], retryable=parsed["retryable"]),
            )
        if not valid or not isinstance(data, dict):
            raise LiveExecutionError(
                "live_quote_malformed",
                "quote service returned a malformed response",
                502,
            )
        try:
            record = self._parse_quote(data)
        except ValueError as exc:
            raise LiveExecutionError(
                "live_quote_malformed",
                f"quote service returned an unusable quote ({exc})",
                502,
            ) from exc

        now = self._clock()
        try:
            state = self._budget_state(now)
        except AuditStoreError as exc:
            raise LiveExecutionError(
                "live_store_unavailable",
                "live execution journal is unavailable",
                503,
            ) from exc
        reasons = self._local_execution_reasons(record, state)
        record["executable"] = not record["warnings"] and not reasons
        record["reasons"] = reasons
        record["expires_ts"] = now + self.quote_ttl_sec
        record["created_ts"] = now
        quote_id = "lq_" + secrets.token_hex(8)
        record["quote_id"] = quote_id
        with self._quotes_lock:
            # Prune expired quotes and bound the in-memory quote table.
            for qid in [
                key
                for key, item in self._quotes.items()
                if item["expires_ts"] <= now
            ]:
                self._quotes.pop(qid, None)
            if len(self._quotes) >= 256:
                oldest = min(self._quotes, key=lambda k: self._quotes[k]["created_ts"])
                self._quotes.pop(oldest, None)
            self._quotes[quote_id] = record

        snapshot = self._budget_public_for_config(state)
        result = {
            "mode": "dry_quote",
            "quote_id": quote_id,
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "from": self._preset["from_label"],
            "to": self._preset["to_label"],
            "amount_in": self._preset["amount_in"],
            "amount_out": record["amount_out"],
            "min_amount_out": record["min_amount_out"],
            "fee_bps": record["fee_bps"],
            "spend_usd": record["spend_usd"],
            "owner_approval": record["owner_approval"],
            "confidential": True,
            "warnings": record["warnings"],
            "executable": record["executable"],
            "reasons": list(record["reasons"]),
            "expires_at": _utc_iso(record["expires_ts"]),
            "expires_in_sec": self.quote_ttl_sec,
            "caps": self._caps_public(),
            "budget": snapshot,
        }
        observability.log_event(
            "live_quote",
            request_id=request_id,
            executable=record["executable"],
            warnings=len(record["warnings"]),
            spend_usd=record["spend_usd"],
        )
        return result

    def _parse_quote(self, data: dict) -> dict:
        if data.get("dry") is not True:
            raise ValueError("dry quote did not confirm dry=true")
        if data.get("type") != "swap":
            raise ValueError("dry quote has an unexpected type")
        quote = data.get("quote")
        spend = data.get("spend")
        if not isinstance(quote, dict) or not isinstance(spend, dict):
            raise ValueError("dry quote is missing quote/spend")
        owner_approval = data.get("owner_approval")
        if not isinstance(owner_approval, bool):
            raise ValueError("owner_approval is malformed")
        warnings = self._normalize_warnings(data.get("warnings"))
        amount_out = _parse_atomic(quote.get("amount_out"), "quote.amount_out")
        min_out = _parse_atomic(quote.get("min_amount_out"), "quote.min_amount_out")
        if amount_out <= 0 or min_out <= 0 or min_out > amount_out:
            raise ValueError("quote output amounts are out of range")
        if "amount_in" in quote:
            echoed = _parse_atomic(quote.get("amount_in"), "quote.amount_in")
            if echoed != int(self._preset["atomic_amount"]):
                raise ValueError("quote echoed a different input amount")
        fee_bps = _parse_fee_bps(data.get("fee"))
        raw_spend = spend.get("amount_usd")
        spend_usd = None if raw_spend is None else float(_parse_usd(raw_spend, "spend.amount_usd"))
        return {
            "preset_id": self._preset["id"],
            "amount_out": _display_amount(
                amount_out, self._preset["destination_decimals"]
            ),
            "min_amount_out": _display_amount(
                min_out, self._preset["destination_decimals"]
            ),
            "fee_bps": fee_bps,
            "spend_usd": spend_usd,
            "owner_approval": owner_approval,
            "warnings": warnings,
        }

    def _local_execution_reasons(self, record: dict, state: dict) -> list[str]:
        reasons: list[str] = []
        if record["warnings"]:
            reasons.append("quote_has_warnings")
        if record["owner_approval"]:
            reasons.append("owner_approval_required")
        spend = record.get("spend_usd")
        if spend is None:
            reasons.append("spend_price_unavailable")
        else:
            spend_dec = Decimal(str(spend))
            if spend_dec > Decimal(str(self.max_tx_usd)):
                reasons.append("per_transaction_cap_exceeded")
            if state["actions_remaining"] <= 0:
                reasons.append("hourly_action_limit_reached")
            if state["daily_spent"] + spend_dec > state["daily_limit"]:
                reasons.append("daily_budget_exceeded")
        return reasons

    def _get_quote(self, quote_id: str) -> dict:
        if not isinstance(quote_id, str) or not quote_id.strip():
            raise LiveExecutionError("live_quote_invalid", "quote_id is required", 400)
        now = self._clock()
        with self._quotes_lock:
            record = self._quotes.get(quote_id.strip())
            if record is not None and record["expires_ts"] <= now:
                self._quotes.pop(quote_id.strip(), None)
                record = None
                expired = True
            else:
                expired = False
        if record is None:
            if expired:
                raise LiveExecutionError(
                    "live_quote_expired",
                    "the dry quote expired; request a fresh quote before confirming",
                    410,
                )
            raise LiveExecutionError(
                "live_quote_invalid",
                "quote not found; request a fresh dry quote before confirming",
                409,
            )
        return record

    # ── live execute ──────────────────────────────────────────────────────────

    def _resolve_idempotency_key(self, raw: object) -> str:
        if raw is None:
            return "live-" + secrets.token_hex(12)
        if not isinstance(raw, str) or not _IDEM_KEY_RE.match(raw.strip()):
            raise LiveExecutionError(
                "live_invalid_idempotency_key",
                "idempotency_key must be 8-128 characters of letters, digits, '.', '_', ':', '-'",
                400,
            )
        return raw.strip()

    def _header_live(self, key: str) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-API-Key": self.api_key,
            "X-Grant-Token": self.grant_token,
            "Idempotency-Key": key,
        }

    @staticmethod
    def _header_read() -> dict[str, str]:
        return {"Accept": "application/json"}

    def _audit_fields(self, ref: dict | None) -> dict:
        if not isinstance(ref, dict) or not ref.get("audit_ref"):
            return {
                "audit_ref": None,
                "audit_sha256": None,
                "audit_entry_hash": None,
                "audit_persisted": False,
            }
        # 128-bit fingerprints only; full digests stay in /api/audit/{ref}.
        return {
            "audit_ref": ref["audit_ref"],
            "audit_sha256": str(ref.get("audit_sha256") or "")[:32] or None,
            "audit_entry_hash": str(ref.get("audit_entry_hash") or "")[:32] or None,
            "audit_persisted": True,
        }

    def _audit_fields_for_ref(self, audit_ref: str | None) -> dict:
        if not audit_ref or self.audit_store is None:
            return self._audit_fields(None)
        try:
            row = self.audit_store.get_run(audit_ref)
        except AuditStoreError:
            row = None
        if not row:
            return self._audit_fields(None)
        return self._audit_fields(
            {
                "audit_ref": row["audit_ref"],
                "audit_sha256": row["bundle_sha256"],
                "audit_entry_hash": row["entry_hash"],
            }
        )

    def _persist_audit(
        self,
        record: dict,
        *,
        key: str,
        action_status: str,
        upstream_status: str | None,
        correlation_id: str | None,
        error_code: str | None,
        decision: str,
        request_id: str | None,
    ) -> dict:
        if self.audit_store is None:
            return self._audit_fields(None)
        bundle = {
            "request_id": request_id,
            "kind": "live_swap",
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "amount_in": self._preset["amount_in"],
            "amount_out": record.get("amount_out"),
            "min_amount_out": record.get("min_amount_out"),
            "spend_usd": record.get("spend_usd"),
            "quote_id": record.get("quote_id"),
            "idempotency_key": key,
            "correlation_id": correlation_id,
            "status": upstream_status or action_status,
            "action_status": action_status,
            "error_code": error_code,
            "decision": decision,
            "warnings": list(record.get("warnings") or []),
            "caps": self._caps_public(),
        }
        try:
            ref = self.audit_store.append_run(
                str(request_id or observability.new_request_id()),
                bundle,
                kind="live_swap",
                decision=decision,
                final_status=upstream_status or action_status,
                execution_mode="live",
                mode={
                    "execution_mode": "live",
                    "mode_label": "LIVE",
                    "adapter_mode": "agent_api_dry_run",
                },
            )
        except Exception:  # noqa: BLE001 — never lose the live outcome over audit
            observability.log_event(
                "live_audit_persist_failed",
                level="error",
                request_id=request_id,
                kind="live_swap",
            )
            return self._audit_fields(None)
        return self._audit_fields(ref)

    def _update_action(self, key: str, **fields: Any) -> dict | None:
        if self.audit_store is None:
            return None
        try:
            if "status" not in fields:
                current = self.audit_store.get_live_action(key)
                if current is None:
                    return None
                fields["status"] = current["status"]
            return self.audit_store.update_live_action(key, **fields)
        except AuditStoreError:
            observability.log_event(
                "live_action_update_failed",
                level="error",
                result="audit_store_error",
            )
            return None

    def _accepted_payload(
        self,
        record: dict,
        *,
        key: str,
        correlation_id: str,
        upstream_status: str,
        action_status: str,
        request_id: str | None,
        replayed: bool = False,
        recovered: bool = False,
        audit_fields: dict | None = None,
    ) -> dict:
        return {
            "_http_status": 202,
            "mode": "live",
            "status": upstream_status,
            "action_status": action_status,
            "terminal": upstream_status in TERMINAL_UPSTREAM,
            "correlation_id": correlation_id,
            "idempotency_key": key,
            "quote_id": record.get("quote_id"),
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "amount_in": self._preset["amount_in"],
            "spend_usd": record.get("spend_usd"),
            "replayed": bool(replayed),
            "recovered": bool(recovered),
            "request_id": request_id,
            **(audit_fields or self._audit_fields(None)),
        }

    def execute(
        self,
        quote_id: str,
        confirm: bool,
        idempotency_key: str | None = None,
        request_id: str | None = None,
    ) -> dict:
        """Execute the single allowlisted live swap after explicit confirmation."""
        self._require_ready()
        if confirm is not True:
            raise LiveExecutionError(
                "live_confirmation_required",
                "confirm must be true to submit a live swap",
                400,
            )
        record = self._get_quote(quote_id)
        if not record.get("executable"):
            reasons = ", ".join(record.get("reasons") or ["quote_not_executable"])
            raise LiveExecutionError(
                "live_quote_not_executable",
                "this quote cannot be executed live: " + reasons,
                409,
            )
        key = self._resolve_idempotency_key(idempotency_key)
        if self.audit_store is None:
            raise LiveExecutionError(
                "live_store_unavailable",
                "live execution journal is unavailable",
                503,
            )
        body = dict(self._live_body)
        if tuple(body) != LIVE_SWAP_FIELDS:
            raise LiveExecutionError(
                "live_boundary_violation", "outbound live swap body is invalid", 500
            )
        try:
            body_sha = self.audit_store.body_sha256(body)
            existing = self.audit_store.get_live_action(key)
        except AuditStoreError as exc:
            raise LiveExecutionError(
                "live_store_unavailable",
                "live execution journal is unavailable",
                503,
            ) from exc
        if existing is not None:
            if existing.get("body_sha256") != body_sha:
                raise LiveExecutionError(
                    "idempotency_conflict",
                    "idempotency_key was already used with a different request body",
                    409,
                )
            return self._replay(existing, record, request_id=request_id)

        if not self._wallet_lock.acquire(blocking=False):
            raise LiveExecutionError(
                "wallet_busy",
                "another live swap is in progress; retry shortly",
                409,
                retry_after=1,
            )
        try:
            # Re-check inside the single-flight lock (another request may have
            # committed the same key between the lookup above and the lock).
            try:
                existing = self.audit_store.get_live_action(key)
            except AuditStoreError as exc:
                raise LiveExecutionError(
                    "live_store_unavailable",
                    "live execution journal is unavailable",
                    503,
                ) from exc
            if existing is not None:
                if existing.get("body_sha256") != body_sha:
                    raise LiveExecutionError(
                        "idempotency_conflict",
                        "idempotency_key was already used with a different request body",
                        409,
                    )
                return self._replay(existing, record, request_id=request_id)

            now = self._clock()
            try:
                state = self._budget_state(now)
            except AuditStoreError as exc:
                raise LiveExecutionError(
                    "live_store_unavailable",
                    "live execution journal is unavailable",
                    503,
                ) from exc
            cap_reasons = self._local_execution_reasons(record, state)
            if cap_reasons:
                code = cap_reasons[0]
                raise LiveExecutionError(
                    code,
                    "live demo cap reached: " + ", ".join(cap_reasons),
                    409,
                    retry_after=1 if "hourly" in code or "daily" in code else None,
                )

            # Write-ahead journal row BEFORE any money action is dispatched.
            try:
                self.audit_store.insert_live_action(
                    key,
                    preset_id=self._preset["id"],
                    body=body,
                    notional_usd=float(record["spend_usd"]),
                    quote_id=record.get("quote_id"),
                    now=now,
                )
            except AuditStoreError as exc:
                # Duplicate key race or unavailable journal: fail closed.
                try:
                    raced = self.audit_store.get_live_action(key)
                except AuditStoreError:
                    raced = None
                if raced is not None and raced.get("body_sha256") == body_sha:
                    return self._replay(raced, record, request_id=request_id)
                raise LiveExecutionError(
                    "live_store_unavailable",
                    "live execution journal is unavailable",
                    503,
                ) from exc

            return self._dispatch_live(record, key, request_id=request_id)
        finally:
            self._wallet_lock.release()

    def _replay(self, existing: dict, record: dict, *, request_id: str | None) -> dict:
        """Resolve an existing idempotency key without ever re-sending blindly."""
        key = existing["idempotency_key"]
        if existing.get("status") == "REFUSED":
            code = _safe_code(existing.get("error_code"), "live_refused")
            raise LiveExecutionError(
                code,
                "this idempotency key was already refused; start a new attempt with a new key",
                409,
                audit_ref=existing.get("audit_ref"),
            )
        correlation_id = existing.get("correlation_id")
        action_status = existing.get("status") or "PENDING"
        upstream_status = existing.get("upstream_status")
        recovered = False
        if not correlation_id:
            try:
                correlation_id = self._lookup_correlation_id(key)
            except _RecoveryFailure:
                correlation_id = None
            if correlation_id:
                action_status = "SUBMITTED"
                upstream_status = "QUEUED"
                self._update_action(
                    key,
                    status="SUBMITTED",
                    correlation_id=correlation_id,
                    upstream_status=upstream_status,
                )
                recovered = True
        if correlation_id:
            try:
                status_data = self._fetch_status(correlation_id)
            except LiveExecutionError:
                status_data = None
            if status_data is not None:
                upstream_status = status_data["status"]
                action_status = _LOCAL_STATUS_BY_UPSTREAM[upstream_status]
                self._update_action(
                    key,
                    status=action_status,
                    correlation_id=correlation_id,
                    upstream_status=upstream_status,
                )
            elif upstream_status not in UPSTREAM_STATUSES:
                upstream_status = "QUEUED"
            audit_fields = self._audit_fields_for_ref(existing.get("audit_ref"))
            if not audit_fields["audit_persisted"]:
                audit_fields = self._persist_audit(
                    record,
                    key=key,
                    action_status=action_status,
                    upstream_status=upstream_status,
                    correlation_id=correlation_id,
                    error_code=existing.get("error_code"),
                    decision="submitted",
                    request_id=request_id,
                )
                if audit_fields.get("audit_ref"):
                    self._update_action(key, audit_ref=audit_fields["audit_ref"])
            return self._accepted_payload(
                record,
                key=key,
                correlation_id=correlation_id,
                upstream_status=upstream_status,
                action_status=action_status,
                request_id=request_id,
                replayed=True,
                recovered=recovered,
                audit_fields=audit_fields,
            )

        # Existing row with no correlation id yet: never resend; surface UNCERTAIN.
        if action_status in ("PENDING", "SUBMITTED", "UNCERTAIN"):
            action_status = "UNCERTAIN"
            upstream_status = "UNCERTAIN"
            self._update_action(
                key, status="UNCERTAIN", error_code=existing.get("error_code") or "response_lost"
            )
        elif upstream_status not in UPSTREAM_STATUSES:
            upstream_status = "UNCERTAIN" if action_status == "UNCERTAIN" else "FAILED"
        audit_fields = self._audit_fields_for_ref(existing.get("audit_ref"))
        if not audit_fields["audit_persisted"]:
            audit_fields = self._persist_audit(
                record,
                key=key,
                action_status=action_status,
                upstream_status=upstream_status,
                correlation_id=None,
                error_code=existing.get("error_code") or "response_lost",
                decision="uncertain",
                request_id=request_id,
            )
            if audit_fields.get("audit_ref"):
                self._update_action(key, audit_ref=audit_fields["audit_ref"])
        return {
            "_http_status": 202,
            "mode": "live",
            "status": upstream_status,
            "action_status": action_status,
            "terminal": False,
            "correlation_id": None,
            "idempotency_key": key,
            "quote_id": record.get("quote_id"),
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "amount_in": self._preset["amount_in"],
            "spend_usd": record.get("spend_usd"),
            "replayed": True,
            "recovered": False,
            "message": "outcome not yet confirmed; poll /api/live/status by idempotency_key (do not resend)",
            "request_id": request_id,
            **audit_fields,
        }

    def _dispatch_live(self, record: dict, key: str, *, request_id: str | None) -> dict:
        headers = self._header_live(key)
        try:
            status, data, valid = self._request(
                "POST",
                self._agent_path("swap"),
                headers=headers,
                body=self._live_body,
            )
        except _TransportFailure as exc:
            return self._recover_or_uncertain(
                record, key, request_id=request_id, reason=exc.reason or "transport_error"
            )

        if status in (200, 202):
            try:
                correlation_id, upstream_status = self._upstream_status_value(data)
            except ValueError:
                return self._recover_or_uncertain(
                    record,
                    key,
                    request_id=request_id,
                    reason="malformed_live_response",
                )
            action_status = _LOCAL_STATUS_BY_UPSTREAM[upstream_status]
            self._update_action(
                key,
                status=action_status,
                correlation_id=correlation_id,
                upstream_status=upstream_status,
            )
            audit_fields = self._persist_audit(
                record,
                key=key,
                action_status=action_status,
                upstream_status=upstream_status,
                correlation_id=correlation_id,
                error_code=None,
                decision="submitted",
                request_id=request_id,
            )
            if audit_fields.get("audit_ref"):
                self._update_action(key, audit_ref=audit_fields["audit_ref"])
            observability.log_event(
                "live_swap_submitted",
                request_id=request_id,
                upstream_status=upstream_status,
                correlation_id=correlation_id,
                spend_usd=record.get("spend_usd"),
            )
            return self._accepted_payload(
                record,
                key=key,
                correlation_id=correlation_id,
                upstream_status=upstream_status,
                action_status=action_status,
                request_id=request_id,
                audit_fields=audit_fields,
            )

        if status >= 500 or status in (408, 425) or not valid:
            return self._recover_or_uncertain(
                record,
                key,
                request_id=request_id,
                reason=f"upstream_http_{status}",
            )

        # 4xx pre-admission refusal: record REFUSED (releases local budget), audit,
        # then surface the stable upstream code to the caller.
        parsed = self._parse_error_document(data)
        mapped_code = self._map_refusal_code(parsed["code"], status)
        http_status = self._map_refusal_http(mapped_code, status)
        retry_after = self._retry_after(
            parsed["available_at"], retryable=parsed["retryable"]
        )
        if http_status == 429 and retry_after is None:
            retry_after = 1.0
        action = self._update_action(key, status="REFUSED", error_code=parsed["code"])
        audit_fields = self._persist_audit(
            record,
            key=key,
            action_status="REFUSED",
            upstream_status=None,
            correlation_id=None,
            error_code=parsed["code"],
            decision="refused",
            request_id=request_id,
        )
        if action is not None and audit_fields.get("audit_ref"):
            self._update_action(key, audit_ref=audit_fields["audit_ref"])
        observable = parsed["detail"] or parsed["code"]
        message = f"live swap refused: {observable}"[:280]
        observability.log_event(
            "live_swap_refused",
            level="warning",
            request_id=request_id,
            upstream_status=status,
            code=parsed["code"],
        )
        raise LiveExecutionError(
            mapped_code,
            message,
            http_status,
            retry_after=retry_after,
            audit_ref=audit_fields.get("audit_ref"),
        )

    @staticmethod
    def _map_refusal_code(upstream_code: str, status: int) -> str:
        if upstream_code and upstream_code != "upstream_error":
            if status in (401, 403) and upstream_code in (
                "invalid_api_key",
                "api_key_retired",
                "unauthorized",
                "forbidden",
                "grant_invalid",
                "grant_revoked",
                "grant_expired",
            ):
                return "live_auth_failed"
            return upstream_code
        return {
            400: "live_request_refused",
            401: "live_auth_failed",
            403: "live_auth_failed",
            404: "live_not_found",
            409: "live_conflict",
            410: "live_gone",
            429: "rate_limited",
        }.get(status, "live_refused")

    @staticmethod
    def _map_refusal_http(code: str, status: int) -> int:
        if code in ("live_auth_failed",):
            return 503
        if code == "rate_limited" or status == 429:
            return 429
        if status == 400 and code == "live_request_refused":
            return 400
        return 409

    def _recover_or_uncertain(
        self,
        record: dict,
        key: str,
        *,
        request_id: str | None,
        reason: str,
    ) -> dict:
        """Resolve a lost/uncertain live response without re-sending it."""
        correlation_id = None
        upstream_status = None
        recovered = False
        try:
            correlation_id = self._lookup_correlation_id(key)
        except _RecoveryFailure:
            correlation_id = None
        if correlation_id:
            try:
                status_data = self._fetch_status(correlation_id)
            except LiveExecutionError:
                status_data = None
            if status_data is not None:
                upstream_status = status_data["status"]
            else:
                upstream_status = "QUEUED"
            recovered = True
            action_status = _LOCAL_STATUS_BY_UPSTREAM[upstream_status]
            self._update_action(
                key,
                status=action_status,
                correlation_id=correlation_id,
                upstream_status=upstream_status,
            )
            audit_fields = self._persist_audit(
                record,
                key=key,
                action_status=action_status,
                upstream_status=upstream_status,
                correlation_id=correlation_id,
                error_code=None,
                decision="submitted",
                request_id=request_id,
            )
            if audit_fields.get("audit_ref"):
                self._update_action(key, audit_ref=audit_fields["audit_ref"])
            observability.log_event(
                "live_swap_recovered",
                request_id=request_id,
                upstream_status=upstream_status,
                correlation_id=correlation_id,
            )
            return self._accepted_payload(
                record,
                key=key,
                correlation_id=correlation_id,
                upstream_status=upstream_status,
                action_status=action_status,
                request_id=request_id,
                recovered=True,
                audit_fields=audit_fields,
            )

        # No correlation id could be resolved: keep the action UNCERTAIN.
        self._update_action(key, status="UNCERTAIN", error_code=reason)
        audit_fields = self._persist_audit(
            record,
            key=key,
            action_status="UNCERTAIN",
            upstream_status="UNCERTAIN",
            correlation_id=None,
            error_code=reason,
            decision="uncertain",
            request_id=request_id,
        )
        if audit_fields.get("audit_ref"):
            self._update_action(key, audit_ref=audit_fields["audit_ref"])
        observability.log_event(
            "live_swap_uncertain",
            level="warning",
            request_id=request_id,
            reason=reason,
        )
        return {
            "_http_status": 202,
            "mode": "live",
            "status": "UNCERTAIN",
            "action_status": "UNCERTAIN",
            "terminal": False,
            "correlation_id": None,
            "idempotency_key": key,
            "quote_id": record.get("quote_id"),
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "amount_in": self._preset["amount_in"],
            "spend_usd": record.get("spend_usd"),
            "replayed": False,
            "recovered": False,
            "message": "outcome unknown; poll /api/live/status by idempotency_key (do not resend)",
            "request_id": request_id,
            **audit_fields,
        }

    # ── read-only status / recovery ───────────────────────────────────────────

    def _lookup_operations(self, key: str) -> list[dict]:
        headers = {**self._header_read(), "X-API-Key": self.api_key}
        path = self._agent_path(
            "operations?idempotency_key=" + urlquote(key, safe="")
        )
        try:
            status, data, valid = self._request("GET", path, headers=headers)
        except _TransportFailure as exc:
            raise _RecoveryFailure(exc.reason) from exc
        if status != 200 or not valid or not isinstance(data, dict):
            raise _RecoveryFailure(f"operations_http_{status}")
        entries = data.get("data")
        if not isinstance(entries, list):
            raise _RecoveryFailure("operations_malformed")
        return [item for item in entries if isinstance(item, dict)]

    def _lookup_correlation_id(self, key: str) -> str | None:
        entries = self._lookup_operations(key)
        for entry in entries:
            corr = entry.get("correlation_id")
            if isinstance(corr, str) and _CORRELATION_RE.match(corr):
                return corr
        return None

    def _fetch_status(self, correlation_id: str) -> dict:
        headers = {**self._header_read(), "X-API-Key": self.api_key}
        path = (
            "/v1/status?correlation_id="
            + urlquote(correlation_id, safe="")
            + "&wait_ms=2000"
        )
        try:
            status, data, valid = self._request("GET", path, headers=headers)
        except _TransportFailure as exc:
            raise LiveExecutionError(
                "live_status_unavailable",
                "upstream status service is unavailable",
                502,
                retry_after=1,
            ) from exc
        if status != 200 or not valid:
            parsed = self._parse_error_document(data)
            if status == 404:
                raise LiveExecutionError(
                    "live_operation_not_found",
                    "operation not found upstream",
                    404,
                )
            raise LiveExecutionError(
                "live_status_unavailable",
                parsed["detail"] or f"upstream status returned HTTP {status}",
                502,
                retry_after=self._retry_after(
                    parsed["available_at"], retryable=parsed["retryable"]
                ),
            )
        try:
            echoed_corr, upstream_status = self._upstream_status_value(data)
        except ValueError as exc:
            raise LiveExecutionError(
                "live_status_malformed",
                "upstream status response was malformed",
                502,
            ) from exc
        if echoed_corr != correlation_id:
            raise LiveExecutionError(
                "live_status_malformed",
                "upstream status response referenced a different operation",
                502,
            )
        failure_code = data.get("failure_code")
        failure_code = _safe_code(failure_code) or None
        updated_at = data.get("updated_at")
        if not isinstance(updated_at, str):
            updated_at = None
        return {
            "correlation_id": correlation_id,
            "status": upstream_status,
            "terminal": upstream_status in TERMINAL_UPSTREAM,
            "failure_code": failure_code,
            "updated_at": updated_at,
            "type": data.get("type") if isinstance(data.get("type"), str) else None,
        }

    def _find_action_by_correlation(self, correlation_id: str) -> dict | None:
        if self.audit_store is None:
            return None
        try:
            actions = self.audit_store.list_live_actions_since(0.0)
        except AuditStoreError:
            return None
        for action in reversed(actions):
            if action.get("correlation_id") == correlation_id:
                return action
        return None

    def status(
        self,
        *,
        correlation_id: str = "",
        idempotency_key: str = "",
    ) -> dict:
        """Read-only status poll / idempotency-key recovery (never re-sends)."""
        self._require_ready()
        if correlation_id in (None, ""):
            correlation_id = ""
        if idempotency_key is None:
            idempotency_key = ""
        if not isinstance(correlation_id, str) or not isinstance(idempotency_key, str):
            raise LiveExecutionError(
                "live_status_query_invalid",
                "correlation_id and idempotency_key must be strings",
                400,
            )
        correlation_id = correlation_id.strip()
        idempotency_key = idempotency_key.strip()
        if not correlation_id and not idempotency_key:
            raise LiveExecutionError(
                "live_status_query_required",
                "correlation_id or idempotency_key is required",
                400,
            )
        if correlation_id and not _CORRELATION_RE.match(correlation_id):
            raise LiveExecutionError(
                "live_status_query_invalid",
                "correlation_id is malformed",
                400,
            )
        if idempotency_key and not _IDEM_KEY_RE.match(idempotency_key):
            raise LiveExecutionError(
                "live_invalid_idempotency_key",
                "idempotency_key is malformed",
                400,
            )

        action = None
        if idempotency_key and self.audit_store is not None:
            try:
                action = self.audit_store.get_live_action(idempotency_key)
            except AuditStoreError:
                action = None
        if not correlation_id and action is not None:
            stored = action.get("correlation_id")
            if isinstance(stored, str) and _CORRELATION_RE.match(stored):
                correlation_id = stored
        if not correlation_id and action is not None and action.get("status") == "REFUSED":
            return {
                "mode": "live",
                "status": "REFUSED",
                "action_status": "REFUSED",
                "terminal": True,
                "correlation_id": None,
                "idempotency_key": idempotency_key,
                "error_code": action.get("error_code"),
                "preset_id": self._preset["id"],
                "route": self._preset["label"],
                **self._audit_fields_for_ref(action.get("audit_ref")),
            }
        if not correlation_id and idempotency_key:
            try:
                correlation_id = self._lookup_correlation_id(idempotency_key)
            except _RecoveryFailure:
                correlation_id = None
            if correlation_id and action is not None:
                self._update_action(
                    idempotency_key,
                    correlation_id=correlation_id,
                    status="SUBMITTED" if action.get("status") in ("PENDING", "UNCERTAIN") else action.get("status", "SUBMITTED"),
                )
                action = self.audit_store.get_live_action(idempotency_key) if self.audit_store else action
            elif not correlation_id:
                raise LiveExecutionError(
                    "live_operation_unresolved",
                    "operation not found yet; wait and poll again",
                    409,
                    retry_after=2,
                )
        if not correlation_id:
            raise LiveExecutionError(
                "live_operation_unresolved",
                "could not resolve a correlation_id for this idempotency key",
                409,
                retry_after=2,
            )

        status_data = self._fetch_status(correlation_id)
        upstream_status = status_data["status"]
        action_status = _LOCAL_STATUS_BY_UPSTREAM[upstream_status]
        if action is None:
            action = self._find_action_by_correlation(correlation_id)
        if action is not None:
            self._update_action(
                action["idempotency_key"],
                status=action_status,
                upstream_status=upstream_status,
            )
            updated = (
                self.audit_store.get_live_action(action["idempotency_key"])
                if self.audit_store is not None
                else action
            )
            if updated is not None:
                action = updated
        audit_fields = (
            self._audit_fields_for_ref(action.get("audit_ref"))
            if action is not None
            else self._audit_fields(None)
        )
        return {
            "mode": "live",
            "status": upstream_status,
            "action_status": action_status,
            "terminal": status_data["terminal"],
            "correlation_id": correlation_id,
            "idempotency_key": action.get("idempotency_key") if action else idempotency_key or None,
            "preset_id": self._preset["id"],
            "route": self._preset["label"],
            "amount_in": self._preset["amount_in"],
            "failure_code": status_data.get("failure_code"),
            "updated_at": status_data.get("updated_at"),
            **audit_fields,
        }


class _RecoveryFailure(Exception):
    """Internal marker for lookup/operations failures."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


__all__ = [
    "DEFAULT_PRESET_ID",
    "LIVE_SWAP_FIELDS",
    "DRY_SWAP_FIELDS",
    "LiveExecutionError",
    "LiveExecutor",
]
