"""Structured JSON logging + request IDs (stdlib only).

Every log line is one JSON object written to stderr; string fields pass
through the central redaction layer so request text, amounts and secrets are
never written to logs. Event payloads only contain operational metadata
(statuses, durations, counts, error codes) — never raw user input.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

from src import telemetry

_LEVELS = {"debug": 10, "info": 20, "warning": 30, "error": 40}
_log_lock = threading.Lock()


def new_request_id() -> str:
    return uuid.uuid4().hex


def _configured_level() -> int:
    return _LEVELS.get(os.environ.get("MVP_LOG_LEVEL", "info").strip().lower(), 20)


def log_event(event: str, *, level: str = "info", **fields: Any) -> None:
    """Write one redacted JSON log line to stderr (thread-safe)."""
    if _LEVELS.get(level, 20) < _configured_level():
        return
    record: dict[str, Any] = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "event": event,
    }
    for key, value in fields.items():
        if isinstance(value, str):
            record[key] = telemetry.redact_text(value)
        elif value is None or isinstance(value, (int, float, bool)):
            record[key] = value
        else:
            record[key] = telemetry.redact(value)
    try:
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":"), default=str)
        with _log_lock:
            sys.stderr.write(line + "\n")
            sys.stderr.flush()
    except Exception:  # noqa: BLE001 — logging must never break the pipeline
        return
