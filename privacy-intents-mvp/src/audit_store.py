"""Persistent, redacted, hash-chained audit store (stdlib SQLite only).

Every pipeline run and every live-execution attempt is recorded here:

- ``runs``          append-only, redacted audit bundles. Each row is linked to
                    the previous one with a SHA-256 hash chain so later edits to
                    a stored bundle are detectable. The bundle is re-redacted
                    before storage (defense in depth) and capped in size.
- ``live_actions``  write-ahead journal for live swaps: the Idempotency-Key,
                    canonical request body and status are recorded *before* any
                    money action is dispatched, so a crash or retry can never
                    double-spend. This table also backs the server-side spend
                    caps (per day / per hour).

The store never holds API keys, grant tokens, owner keys, raw notes or wallet
addresses: only already-redacted artifacts and the whitelisted swap body.

SQLite is single-process by design: the web app is a single process with a
bounded worker pool (``WebApp._slots``), so one connection guarded by a lock is
sufficient. ``:memory:`` is supported for tests and local mock runs.
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from src import telemetry

DEFAULT_RETENTION_DAYS = 90
MAX_BUNDLE_BYTES = 256 * 1024
GENESIS_HASH = "0" * 64
AUDIT_REF_RE = r"^aud_[0-9a-f]{24}$"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_ref TEXT NOT NULL UNIQUE,
    request_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'pipeline',
    decision TEXT,
    final_status TEXT,
    execution_mode TEXT,
    mode_json TEXT NOT NULL,
    bundle_json TEXT NOT NULL,
    bundle_sha256 TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_created_at ON runs(created_at);

CREATE TABLE IF NOT EXISTS live_actions (
    idempotency_key TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    created_ts REAL NOT NULL,
    updated_at TEXT NOT NULL,
    preset_id TEXT NOT NULL,
    body_json TEXT NOT NULL,
    body_sha256 TEXT NOT NULL,
    notional_usd REAL NOT NULL,
    quote_id TEXT,
    status TEXT NOT NULL,
    correlation_id TEXT,
    upstream_status TEXT,
    error_code TEXT,
    audit_ref TEXT
);
CREATE INDEX IF NOT EXISTS live_actions_created_ts ON live_actions(created_ts);
"""


class AuditStoreError(RuntimeError):
    """Fail-closed audit-store error (never includes secrets or bundle text)."""


def _utc_now(now: float | None = None) -> tuple[float, str]:
    ts = time.time() if now is None else float(now)
    stamp = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="seconds")
    return ts, stamp


def _canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def entry_hash(
    *,
    audit_ref: str,
    request_id: str,
    created_at: str,
    kind: str,
    decision: str | None,
    final_status: str | None,
    execution_mode: str | None,
    bundle_sha256: str,
    prev_hash: str,
) -> str:
    """Deterministic hash of one audit row's metadata + bundle hash + prev hash."""
    core = {
        "audit_ref": audit_ref,
        "request_id": request_id,
        "created_at": created_at,
        "kind": kind,
        "decision": decision,
        "final_status": final_status,
        "execution_mode": execution_mode,
        "bundle_sha256": bundle_sha256,
        "prev_hash": prev_hash,
    }
    return _sha256_text(_canonical_json(core))


def _row_to_run(row: sqlite3.Row, *, verify: bool = True) -> dict:
    bundle_json = row["bundle_json"]
    try:
        bundle = json.loads(bundle_json)
    except (json.JSONDecodeError, TypeError):
        bundle = None
    recomputed_bundle = _sha256_text(bundle_json)
    expected_entry = entry_hash(
        audit_ref=row["audit_ref"],
        request_id=row["request_id"],
        created_at=row["created_at"],
        kind=row["kind"],
        decision=row["decision"],
        final_status=row["final_status"],
        execution_mode=row["execution_mode"],
        bundle_sha256=row["bundle_sha256"],
        prev_hash=row["prev_hash"],
    )
    integrity = "ok"
    if verify and (
        recomputed_bundle != row["bundle_sha256"] or expected_entry != row["entry_hash"]
    ):
        integrity = "mismatch"
    return {
        "audit_ref": row["audit_ref"],
        "request_id": row["request_id"],
        "created_at": row["created_at"],
        "kind": row["kind"],
        "decision": row["decision"],
        "final_status": row["final_status"],
        "execution_mode": row["execution_mode"],
        "bundle": bundle,
        "bundle_sha256": row["bundle_sha256"],
        "prev_hash": row["prev_hash"],
        "entry_hash": row["entry_hash"],
        "integrity": integrity,
    }


def _row_to_action(row: sqlite3.Row) -> dict:
    return {
        "idempotency_key": row["idempotency_key"],
        "created_at": row["created_at"],
        "created_ts": row["created_ts"],
        "updated_at": row["updated_at"],
        "preset_id": row["preset_id"],
        "body_json": row["body_json"],
        "body_sha256": row["body_sha256"],
        "notional_usd": row["notional_usd"],
        "quote_id": row["quote_id"],
        "status": row["status"],
        "correlation_id": row["correlation_id"],
        "upstream_status": row["upstream_status"],
        "error_code": row["error_code"],
        "audit_ref": row["audit_ref"],
    }


class AuditStore:
    """Thread-safe SQLite audit store with an append-only hash chain."""

    def __init__(
        self,
        path: str | os.PathLike[str] | None,
        *,
        retention_days: int = DEFAULT_RETENTION_DAYS,
        max_bundle_bytes: int = MAX_BUNDLE_BYTES,
    ):
        if isinstance(retention_days, bool) or not isinstance(retention_days, int) or retention_days < 1:
            raise AuditStoreError("retention_days must be a positive integer")
        if (
            isinstance(max_bundle_bytes, bool)
            or not isinstance(max_bundle_bytes, int)
            or max_bundle_bytes < 1024
        ):
            raise AuditStoreError("max_bundle_bytes must be at least 1024")
        raw_path = ":memory:" if path is None else str(path)
        self.path = raw_path
        self.is_memory = raw_path == ":memory:"
        self.retention_days = retention_days
        self.max_bundle_bytes = max_bundle_bytes
        self._lock = threading.RLock()
        if not self.is_memory:
            parent = Path(raw_path).expanduser().resolve().parent
            try:
                parent.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise AuditStoreError("audit store directory is not creatable") from exc
            self.path = str(Path(raw_path).expanduser().resolve())
        try:
            self._conn = sqlite3.connect(
                self.path,
                timeout=5.0,
                check_same_thread=False,
                isolation_level=None,
            )
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA busy_timeout = 5000")
            if not self.is_memory:
                self._conn.execute("PRAGMA journal_mode = WAL")
                self._conn.execute("PRAGMA synchronous = NORMAL")
            self._conn.executescript(_SCHEMA)
        except sqlite3.Error as exc:
            raise AuditStoreError("audit store could not be opened") from exc

    # ── lifecycle / health ────────────────────────────────────────────────────

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    def ready(self) -> bool:
        """Cheap local health check: readable and writable (rollback probe)."""
        with self._lock:
            try:
                self._conn.execute("SELECT 1 FROM runs LIMIT 1").fetchone()
                self._conn.execute("BEGIN IMMEDIATE")
                self._conn.execute("ROLLBACK")
                return True
            except sqlite3.Error:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                return False

    def stats(self) -> dict:
        with self._lock:
            try:
                runs = int(self._conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0])
                actions = int(
                    self._conn.execute("SELECT COUNT(*) FROM live_actions").fetchone()[0]
                )
                bounds = self._conn.execute(
                    "SELECT MIN(created_at), MAX(created_at) FROM runs"
                ).fetchone()
            except sqlite3.Error as exc:
                raise AuditStoreError("audit store stats unavailable") from exc
        size_bytes = None
        if not self.is_memory:
            try:
                size_bytes = os.path.getsize(self.path)
            except OSError:
                size_bytes = None
        return {
            "backend": "sqlite",
            "persistent": not self.is_memory,
            "runs": runs,
            "live_actions": actions,
            "oldest_run_at": bounds[0],
            "newest_run_at": bounds[1],
            "size_bytes": size_bytes,
            "retention_days": self.retention_days,
        }

    # ── pipeline / live audit bundles ─────────────────────────────────────────

    def append_run(
        self,
        request_id: str,
        bundle: dict,
        *,
        kind: str = "pipeline",
        decision: str | None = None,
        final_status: str | None = None,
        execution_mode: str | None = None,
        mode: dict | None = None,
        now: float | None = None,
    ) -> dict:
        """Persist one redacted bundle; returns its reference and hashes."""
        if not isinstance(request_id, str) or not request_id.strip():
            raise AuditStoreError("request_id is required")
        if not isinstance(bundle, dict):
            raise AuditStoreError("audit bundle must be an object")
        # Defense in depth: the caller already redacted, redact again before
        # anything touches disk.
        redacted = telemetry.redact(bundle)
        bundle_json = _canonical_json(redacted)
        if len(bundle_json.encode("utf-8")) > self.max_bundle_bytes:
            raise AuditStoreError("audit bundle exceeds the size limit")
        bundle_sha = _sha256_text(bundle_json)
        mode_json = _canonical_json(mode or {})
        _ts, created_at = _utc_now(now)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                prev_row = self._conn.execute(
                    "SELECT entry_hash FROM runs ORDER BY seq DESC LIMIT 1"
                ).fetchone()
                prev_hash = prev_row["entry_hash"] if prev_row else GENESIS_HASH
                audit_ref = "aud_" + secrets.token_hex(12)
                ehash = entry_hash(
                    audit_ref=audit_ref,
                    request_id=request_id,
                    created_at=created_at,
                    kind=kind,
                    decision=decision,
                    final_status=final_status,
                    execution_mode=execution_mode,
                    bundle_sha256=bundle_sha,
                    prev_hash=prev_hash,
                )
                cursor = self._conn.execute(
                    """
                    INSERT INTO runs (
                        audit_ref, request_id, created_at, kind, decision,
                        final_status, execution_mode, mode_json, bundle_json,
                        bundle_sha256, prev_hash, entry_hash
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        audit_ref,
                        request_id,
                        created_at,
                        kind,
                        decision,
                        final_status,
                        execution_mode,
                        mode_json,
                        bundle_json,
                        bundle_sha,
                        prev_hash,
                        ehash,
                    ),
                )
                seq = int(cursor.lastrowid)
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise AuditStoreError("audit bundle could not be persisted") from exc
        return {
            "audit_ref": audit_ref,
            "audit_sha256": bundle_sha,
            "audit_entry_hash": ehash,
            "audit_created_at": created_at,
            "audit_seq": seq,
        }

    def get_run(self, audit_ref: str) -> dict | None:
        if not isinstance(audit_ref, str) or not audit_ref.strip():
            return None
        with self._lock:
            try:
                row = self._conn.execute(
                    "SELECT * FROM runs WHERE audit_ref = ?", (audit_ref,)
                ).fetchone()
            except sqlite3.Error as exc:
                raise AuditStoreError("audit lookup failed") from exc
        if row is None:
            return None
        return _row_to_run(row, verify=True)

    def purge(self, *, retention_days: int | None = None, now: float | None = None) -> int:
        """Delete audit runs older than the retention window; returns count."""
        days = self.retention_days if retention_days is None else retention_days
        if isinstance(days, bool) or not isinstance(days, int) or days < 1:
            raise AuditStoreError("retention_days must be a positive integer")
        cutoff = (
            datetime.fromtimestamp(time.time() if now is None else float(now), tz=timezone.utc)
            - timedelta(days=days)
        ).isoformat(timespec="seconds")
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                cur = self._conn.execute(
                    "DELETE FROM runs WHERE created_at < ?", (cutoff,)
                )
                removed = int(cur.rowcount or 0)
                # Live actions: keep anything still in flight; purge settled
                # history outside the same window.
                self._conn.execute(
                    "DELETE FROM live_actions WHERE created_at < ? AND status NOT IN "
                    "('PENDING', 'SUBMITTED', 'UNCERTAIN')",
                    (cutoff,),
                )
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise AuditStoreError("audit retention purge failed") from exc
        return removed

    # ── live-action write-ahead journal / spend caps ──────────────────────────

    @staticmethod
    def body_sha256(body: dict) -> str:
        return _sha256_text(_canonical_json(body))

    def get_live_action(self, idempotency_key: str) -> dict | None:
        with self._lock:
            try:
                row = self._conn.execute(
                    "SELECT * FROM live_actions WHERE idempotency_key = ?",
                    (idempotency_key,),
                ).fetchone()
            except sqlite3.Error as exc:
                raise AuditStoreError("live-action lookup failed") from exc
        return _row_to_action(row) if row is not None else None

    def insert_live_action(
        self,
        idempotency_key: str,
        *,
        preset_id: str,
        body: dict,
        notional_usd: float,
        quote_id: str | None = None,
        audit_ref: str | None = None,
        now: float | None = None,
    ) -> dict:
        """Write-ahead insert (status PENDING). Raises on duplicate key."""
        if not isinstance(notional_usd, (int, float)) or isinstance(notional_usd, bool) or notional_usd < 0:
            raise AuditStoreError("notional_usd must be a non-negative number")
        ts, stamp = _utc_now(now)
        body_json = _canonical_json(body)
        body_sha = _sha256_text(body_json)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                self._conn.execute(
                    """
                    INSERT INTO live_actions (
                        idempotency_key, created_at, created_ts, updated_at,
                        preset_id, body_json, body_sha256, notional_usd,
                        quote_id, status, audit_ref
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
                    """,
                    (
                        idempotency_key,
                        stamp,
                        ts,
                        stamp,
                        preset_id,
                        body_json,
                        body_sha,
                        float(notional_usd),
                        quote_id,
                        audit_ref,
                    ),
                )
                self._conn.execute("COMMIT")
            except sqlite3.IntegrityError as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise AuditStoreError("live action already exists for this idempotency key") from exc
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise AuditStoreError("live action could not be recorded") from exc
        record = self.get_live_action(idempotency_key)
        if record is None:  # pragma: no cover - defensive
            raise AuditStoreError("live action disappeared after insert")
        return record

    def update_live_action(
        self,
        idempotency_key: str,
        *,
        status: str,
        correlation_id: str | None = None,
        upstream_status: str | None = None,
        error_code: str | None = None,
        audit_ref: str | None = None,
        now: float | None = None,
    ) -> dict:
        """Update a live action's status; unspecified columns are preserved."""
        _ts, stamp = _utc_now(now)
        fields = ["status = ?", "updated_at = ?"]
        values: list[Any] = [status, stamp]
        if correlation_id is not None:
            fields.append("correlation_id = ?")
            values.append(correlation_id)
        if upstream_status is not None:
            fields.append("upstream_status = ?")
            values.append(upstream_status)
        if error_code is not None:
            fields.append("error_code = ?")
            values.append(error_code)
        if audit_ref is not None:
            fields.append("audit_ref = ?")
            values.append(audit_ref)
        values.append(idempotency_key)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                cur = self._conn.execute(
                    f"UPDATE live_actions SET {', '.join(fields)} WHERE idempotency_key = ?",
                    tuple(values),
                )
                if cur.rowcount != 1:
                    self._conn.execute("ROLLBACK")
                    raise AuditStoreError("live action not found for update")
                self._conn.execute("COMMIT")
            except AuditStoreError:
                raise
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise AuditStoreError("live action could not be updated") from exc
        record = self.get_live_action(idempotency_key)
        if record is None:  # pragma: no cover - defensive
            raise AuditStoreError("live action disappeared after update")
        return record

    def list_live_actions_since(self, since_ts: float) -> list[dict]:
        with self._lock:
            try:
                rows = self._conn.execute(
                    "SELECT * FROM live_actions WHERE created_ts >= ? ORDER BY created_ts ASC",
                    (float(since_ts),),
                ).fetchall()
            except sqlite3.Error as exc:
                raise AuditStoreError("live-action window query failed") from exc
        return [_row_to_action(row) for row in rows]

    def count_live_actions_since(
        self, since_ts: float, *, statuses: tuple[str, ...] | None = None
    ) -> int:
        query = "SELECT COUNT(*) FROM live_actions WHERE created_ts >= ?"
        params: list[Any] = [float(since_ts)]
        if statuses:
            placeholders = ",".join("?" for _ in statuses)
            query += f" AND status IN ({placeholders})"
            params.extend(statuses)
        with self._lock:
            try:
                row = self._conn.execute(query, tuple(params)).fetchone()
            except sqlite3.Error as exc:
                raise AuditStoreError("live-action count failed") from exc
        return int(row[0]) if row else 0
