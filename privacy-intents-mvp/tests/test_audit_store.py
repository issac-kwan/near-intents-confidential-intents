"""Tests for the persistent, redacted, hash-chained SQLite audit store."""
from __future__ import annotations

import json
import os
import re
import tempfile
import time
import unittest
from pathlib import Path

from src import telemetry
from src.audit_store import (
    AUDIT_REF_RE,
    GENESIS_HASH,
    AuditStore,
    AuditStoreError,
    entry_hash,
)
from src.near_intents_adapter import MockNearIntentsAdapter
from web import WebApp


def _bundle(**extra):
    base = {
        "request_id": "req-test",
        "final_status": "submitted",
        "user_input": "Swap 100 USDC to BNB privately",
        "steps": [{"step": "planner", "output": {"intent": {"amount": "100"}}}],
    }
    base.update(extra)
    return base


class AuditStoreTests(unittest.TestCase):
    def test_append_and_get_run_links_hash_chain(self):
        store = AuditStore(":memory:")
        try:
            first = store.append_run("req-1", _bundle(), final_status="submitted")
            second = store.append_run(
                "req-2", _bundle(), kind="live_swap", final_status="live_submitted",
                execution_mode="live",
            )
            self.assertRegex(first["audit_ref"], AUDIT_REF_RE)
            self.assertNotEqual(first["audit_ref"], second["audit_ref"])
            self.assertEqual(len(GENESIS_HASH), 64)
            row1 = store.get_run(first["audit_ref"])
            row2 = store.get_run(second["audit_ref"])
            self.assertIsNotNone(row1)
            self.assertIsNotNone(row2)
            self.assertEqual(row1["prev_hash"], GENESIS_HASH)
            self.assertEqual(row2["prev_hash"], row1["entry_hash"])
            self.assertEqual(row1["integrity"], "ok")
            self.assertEqual(row2["integrity"], "ok")
            self.assertEqual(row2["kind"], "live_swap")
            self.assertEqual(row2["execution_mode"], "live")
            self.assertEqual(row2["bundle"]["final_status"], "submitted")
            # Entry hash is recomputable from the stored metadata + bundle hash.
            recomputed = entry_hash(
                audit_ref=row1["audit_ref"],
                request_id=row1["request_id"],
                created_at=row1["created_at"],
                kind=row1["kind"],
                decision=row1["decision"],
                final_status=row1["final_status"],
                execution_mode=row1["execution_mode"],
                bundle_sha256=row1["bundle_sha256"],
                prev_hash=row1["prev_hash"],
            )
            self.assertEqual(recomputed, row1["entry_hash"])
            self.assertEqual(len(first["audit_sha256"]), 64)
            self.assertEqual(len(second["audit_entry_hash"]), 64)
        finally:
            store.close()

    def test_redacts_bundle_before_storage(self):
        store = AuditStore(":memory:")
        try:
            grant = "ngt_" + "A" * 24
            secret = "sk-" + "b" * 24
            wallet = "0x" + "a" * 40
            near_acct = "a" * 64
            bundle = _bundle(
                notes="email alice@example.com",
                grant=grant,
                key=secret,
                wallet=wallet,
                account=near_acct,
            )
            ref = store.append_run("req-pii", bundle)
            row = store.get_run(ref["audit_ref"])
            serialized = json.dumps(row["bundle"])
            for leaked in ("alice@example.com", grant, secret, wallet, near_acct):
                self.assertNotIn(leaked, serialized)
            self.assertEqual(telemetry.find_sensitive(serialized), [])
            self.assertEqual(row["integrity"], "ok")
        finally:
            store.close()

    def test_tampering_with_stored_bundle_is_detected(self):
        store = AuditStore(":memory:")
        try:
            ref = store.append_run("req-tamper", _bundle())
            store._conn.execute("BEGIN IMMEDIATE")
            store._conn.execute(
                "UPDATE runs SET bundle_json = ? WHERE audit_ref = ?",
                ('{"tampered":true}', ref["audit_ref"]),
            )
            store._conn.execute("COMMIT")
            row = store.get_run(ref["audit_ref"])
            self.assertEqual(row["integrity"], "mismatch")
        finally:
            store.close()

    def test_purge_respects_retention_window(self):
        store = AuditStore(":memory:", retention_days=30)
        try:
            now = 1_800_000_000.0
            old = store.append_run("req-old", _bundle(), now=now - 40 * 86_400)
            fresh = store.append_run("req-fresh", _bundle(), now=now - 1 * 86_400)
            store.insert_live_action(
                "live-old-settled", preset_id="p", body={"amount": "1"},
                notional_usd=0.1, now=now - 40 * 86_400,
            )
            store.update_live_action("live-old-settled", status="SUCCEEDED", correlation_id="op_1", now=now - 39 * 86_400)
            store.insert_live_action(
                "live-old-active", preset_id="p", body={"amount": "2"},
                notional_usd=0.1, now=now - 40 * 86_400,
            )
            removed = store.purge(now=now)
            self.assertEqual(removed, 1)
            self.assertIsNone(store.get_run(old["audit_ref"]))
            self.assertIsNotNone(store.get_run(fresh["audit_ref"]))
            self.assertIsNone(store.get_live_action("live-old-settled"))
            # In-flight actions are never purged, however old.
            self.assertIsNotNone(store.get_live_action("live-old-active"))
        finally:
            store.close()

    def test_live_action_journal_roundtrip(self):
        store = AuditStore(":memory:")
        try:
            body = {"origin_asset": "a", "destination_asset": "b", "amount": "100000", "confidential": True}
            rec = store.insert_live_action(
                "live-key-1", preset_id="usdc-usdt", body=body,
                notional_usd=0.1, quote_id="q_1", audit_ref="aud_" + "0" * 24,
                now=1_000.0,
            )
            self.assertEqual(rec["status"], "PENDING")
            self.assertEqual(rec["body_sha256"], AuditStore.body_sha256(body))
            with self.assertRaises(AuditStoreError):
                store.insert_live_action(
                    "live-key-1", preset_id="usdc-usdt", body=body, notional_usd=0.1
                )
            updated = store.update_live_action(
                "live-key-1", status="SUBMITTED", correlation_id="op_abc123",
                upstream_status="PROCESSING", now=1_001.0,
            )
            self.assertEqual(updated["status"], "SUBMITTED")
            self.assertEqual(updated["correlation_id"], "op_abc123")
            self.assertEqual(updated["upstream_status"], "PROCESSING")
            self.assertEqual(updated["preset_id"], "usdc-usdt")
            self.assertEqual(updated["quote_id"], "q_1")
            # Unspecified columns survive an update.
            again = store.update_live_action("live-key-1", status="SUCCEEDED", upstream_status="SUCCESS", now=1_002.0)
            self.assertEqual(again["correlation_id"], "op_abc123")
            self.assertEqual(again["audit_ref"], "aud_" + "0" * 24)
            self.assertEqual(len(store.list_live_actions_since(999.0)), 1)
            self.assertEqual(len(store.list_live_actions_since(1_001.5)), 0)
            self.assertEqual(store.count_live_actions_since(999.0), 1)
            self.assertEqual(
                store.count_live_actions_since(999.0, statuses=("SUCCEEDED",)), 1
            )
            self.assertEqual(
                store.count_live_actions_since(999.0, statuses=("PENDING",)), 0
            )
            with self.assertRaises(AuditStoreError):
                store.update_live_action("missing-key", status="FAILED")
        finally:
            store.close()

    def test_file_backed_store_survives_reopen(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "audit.db"
            store = AuditStore(path)
            ref = store.append_run("req-file", _bundle())
            stats = store.stats()
            self.assertTrue(stats["persistent"])
            self.assertEqual(stats["runs"], 1)
            self.assertEqual(stats["backend"], "sqlite")
            self.assertTrue(store.ready())
            store.close()

            reopened = AuditStore(path)
            try:
                row = reopened.get_run(ref["audit_ref"])
                self.assertIsNotNone(row)
                self.assertEqual(row["integrity"], "ok")
                self.assertEqual(row["request_id"], "req-file")
            finally:
                reopened.close()

    def test_bundle_size_cap_and_unwritable_path_fail_closed(self):
        store = AuditStore(":memory:", max_bundle_bytes=1024)
        try:
            with self.assertRaises(AuditStoreError):
                store.append_run("req-big", _bundle(blob="x" * 4096))
        finally:
            store.close()
        with tempfile.TemporaryDirectory() as tmp:
            blocker = Path(tmp) / "not-a-directory"
            blocker.write_text("x", encoding="utf-8")
            with self.assertRaises(AuditStoreError):
                AuditStore(blocker / "audit.db")
        with self.assertRaises(AuditStoreError):
            AuditStore(":memory:", retention_days=0)

    def test_invalid_arguments_fail_closed(self):
        store = AuditStore(":memory:")
        try:
            self.assertIsNone(store.get_run(""))
            self.assertIsNone(store.get_run("not-a-ref"))
            with self.assertRaises(AuditStoreError):
                store.append_run("", _bundle())
            with self.assertRaises(AuditStoreError):
                store.append_run("req", "not-a-dict")  # type: ignore[arg-type]
            with self.assertRaises(AuditStoreError):
                store.insert_live_action(
                    "k", preset_id="p", body={}, notional_usd=True  # type: ignore[arg-type]
                )
        finally:
            store.close()


class WebAuditIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.app = WebApp(adapter=MockNearIntentsAdapter())

    def tearDown(self):
        self.app.close()

    def test_run_returns_audit_ref_and_lookup_verifies(self):
        payload = self.app.run(
            "Swap 100 USDC to BNB privately. notes: reach me at alice@example.com",
            warn_action="sanitize",
        )
        self.assertTrue(payload["audit_persisted"])
        self.assertRegex(payload["audit_ref"], AUDIT_REF_RE)
        self.assertEqual(len(payload["audit_sha256"]), 32)
        self.assertEqual(len(payload["audit_entry_hash"]), 32)
        # The 128-bit display fingerprints never trip the sensitive-data detector.
        self.assertEqual(telemetry.find_sensitive(json.dumps(payload)), [])

        record = self.app.get_audit(payload["audit_ref"])
        self.assertIsNotNone(record)
        self.assertEqual(record["integrity"], "ok")
        self.assertEqual(record["request_id"], payload["request_id"])
        self.assertEqual(record["final_status"], payload["final_status"])
        self.assertTrue(record["bundle_sha256"].startswith(payload["audit_sha256"]))
        self.assertTrue(record["entry_hash"].startswith(payload["audit_entry_hash"]))
        self.assertEqual(record["bundle"]["request_id"], payload["request_id"])
        self.assertEqual(record["bundle"]["final_status"], payload["final_status"])
        self.assertNotIn("alice@example.com", json.dumps(record["bundle"]))
        self.assertEqual(telemetry.find_sensitive(json.dumps(record["bundle"])), [])
        self.assertIsNone(self.app.get_audit("aud_" + "f" * 24))
        self.assertIsNone(self.app.get_audit("../etc/passwd"))

    def test_audit_write_failure_degrades_dry_run_but_is_flagged(self):
        class BrokenStore(AuditStore):
            def append_run(self, *args, **kwargs):
                raise AuditStoreError("simulated store failure")

        store = BrokenStore(":memory:")
        app = WebApp(adapter=MockNearIntentsAdapter(), audit_store=store)
        try:
            payload = app.run("Swap 100 USDC to BNB privately", warn_action="sanitize")
            self.assertEqual(payload["final_status"], "submitted")
            self.assertFalse(payload["audit_persisted"])
            self.assertIsNone(payload["audit_ref"])
            # An unusable audit store always fails readiness (readyz -> 503).
            store.close()
            readiness = app.readiness()
            self.assertFalse(readiness["audit_store"]["ready"])
            self.assertFalse(readiness["ready"])
            self.assertIn("audit_store_unavailable", readiness["audit_store"]["reasons"])
        finally:
            app.close()

    def test_mode_config_status_expose_audit_and_sla_without_secrets(self):
        mode = self.app.mode_info()
        self.assertEqual(mode["execution_mode"], "dry_run_only")
        self.assertFalse(mode["live_execution"])
        cfg = self.app.config_payload()
        self.assertEqual(cfg["audit"]["backend"], "sqlite")
        self.assertEqual(cfg["audit"]["retention_days"], 90)
        self.assertIn("targets", cfg["sla"])
        self.assertEqual(cfg["sla"]["targets"]["availability_monthly_pct"], 99.5)
        self.assertEqual(cfg["live"], {"enabled": False})
        status = self.app.status_payload()
        self.assertEqual(status["status"], "operational")
        self.assertTrue(status["ready"])
        self.assertIn("uptime_sec", status)
        self.assertIn("version", status)
        self.assertEqual(status["components"]["audit_store"]["backend"], "sqlite")
        # Status is public operational metadata and must carry nothing sensitive
        # (config also embeds the public token catalog, whose asset ids are
        # pinned public metadata, so it is checked separately below).
        self.assertEqual(telemetry.find_sensitive(json.dumps(status)), [])
        for secret_like in ("MVP_WEB_AUTH_TOKEN", "NEAR_INTENTS_AGENT_API_KEY", "ngt_"):
            self.assertNotIn(secret_like, json.dumps({"cfg": cfg, "status": status}))

    def test_audit_lookup_route_requires_auth_and_valid_ref(self):
        import threading
        import urllib.error
        import urllib.request

        from web import make_server

        app = WebApp(adapter=MockNearIntentsAdapter(), auth_token="secret-token-1234567890")
        server = make_server("127.0.0.1", 0, app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            def request(path, token=None):
                headers = {"Authorization": f"Bearer {token}"} if token else {}
                req = urllib.request.Request(base + path, headers=headers)
                try:
                    with urllib.request.urlopen(req, timeout=5) as resp:
                        return resp.status, resp.read()
                except urllib.error.HTTPError as exc:
                    return exc.code, exc.read()

            payload = app.run("Swap 100 USDC to BNB privately", warn_action="sanitize")
            ref = payload["audit_ref"]
            status, _ = request(f"/api/audit/{ref}")
            self.assertEqual(status, 401)
            status, body = request(f"/api/audit/{ref}", token="secret-token-1234567890")
            self.assertEqual(status, 200)
            record = json.loads(body)
            self.assertEqual(record["audit_ref"], ref)
            self.assertEqual(record["integrity"], "ok")
            status, _ = request("/api/audit/aud_" + "a" * 24, token="secret-token-1234567890")
            self.assertEqual(status, 404)
            status, _ = request("/api/audit/not-a-ref", token="secret-token-1234567890")
            self.assertEqual(status, 404)
            # /api/status is public operational metadata, never secrets.
            status, body = request("/api/status")
            self.assertEqual(status, 200)
            status_body = json.loads(body)
            self.assertEqual(status_body["status"], "operational")
            self.assertNotIn("secret-token-1234567890", body.decode("utf-8"))
            self.assertEqual(telemetry.find_sensitive(body.decode("utf-8")), [])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
            app.close()


if __name__ == "__main__":
    unittest.main()
