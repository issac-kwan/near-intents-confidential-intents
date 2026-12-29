"""Tests for the documented profile -> Agent API policy mapping."""
from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from src import config
from src.agent_api_adapter import TOKEN_REGISTRY
from src.policy_mapping import (
    PolicyMappingError,
    get_agent_api_policy,
    load_mapping,
)


class PolicyMappingTests(unittest.TestCase):
    def test_mapping_covers_every_local_profile(self):
        data = load_mapping()
        self.assertEqual(
            set(data["profiles"]), set(config.available_profiles())
        )
        self.assertEqual(data["status"], "documented_mapping_not_applied_by_mvp")

    def test_each_policy_is_confidential_swap_only_and_fail_closed(self):
        asset_ids = {meta["asset_id"] for meta in TOKEN_REGISTRY.values()}
        for profile in config.available_profiles():
            with self.subTest(profile=profile):
                policy = get_agent_api_policy(profile)
                self.assertFalse(policy["frozen"])
                self.assertEqual(policy["actions"], ["swap"])
                self.assertTrue(policy["confidential"])
                self.assertEqual(policy["destinations"], {"mode": "only", "list": []})
                self.assertTrue(set(policy["assets"]) <= asset_ids)
                per_tx = policy["limits"]["per_transaction"]
                self.assertEqual(set(per_tx), set(policy["assets"]))
                self.assertTrue(all(str(v).isdigit() and int(v) > 0 for v in per_tx.values()))
                self.assertIsInstance(policy["max_actions_per_hour"], int)
                self.assertGreater(policy["max_actions_per_hour"], 0)

    def test_profile_specific_guardrails(self):
        strict = get_agent_api_policy("strict_paranoid")
        balanced = get_agent_api_policy("balanced_defi")
        fast = get_agent_api_policy("demo_fast")
        self.assertTrue(strict["owner_approval"])
        self.assertGreater(strict["timelock_ms"], 0)
        self.assertFalse(balanced["owner_approval"])
        self.assertEqual(balanced["timelock_ms"], 0)
        self.assertEqual(balanced["budget"]["daily_usd"], "1000")
        self.assertEqual(fast["budget"]["daily_usd"], "10000")
        self.assertGreater(fast["max_actions_per_hour"], balanced["max_actions_per_hour"])
        self.assertEqual(strict["assets"], [
            TOKEN_REGISTRY[sym]["asset_id"]
            for sym in ("USDC", "USDC_BSC", "USDT", "BNB")
        ])

    def test_returned_policy_is_a_defensive_copy(self):
        first = get_agent_api_policy("balanced_defi")
        first["actions"].append("withdraw")
        first["frozen"] = True
        second = get_agent_api_policy("balanced_defi")
        self.assertEqual(second["actions"], ["swap"])
        self.assertFalse(second["frozen"])

    def test_unknown_profile_raises(self):
        with self.assertRaises(PolicyMappingError):
            get_agent_api_policy("does_not_exist")

    def test_invalid_mapping_fails_closed(self):
        base = load_mapping()
        bad_policies = [
            lambda p: p.update(confidential=False),
            lambda p: p.update(actions=["swap", "withdraw"]),
            lambda p: p.update(assets=["not-an-asset"]),
            lambda p: p.update(max_actions_per_hour=True),
            lambda p: p["destinations"].update(mode="any"),
            lambda p: p["destinations"]["list"].append({"action": "transfer"}),
            lambda p: p["limits"]["per_transaction"].update({"bogus": "10"}),
            lambda p: p["limits"].update(per_transaction={}),
            lambda p: p["budget"].update(daily_usd="-1"),
            lambda p: p.update(timelock_ms=-1),
        ]
        for mutate in bad_policies:
            with self.subTest(mutate=mutate):
                data = copy.deepcopy(base)
                mutate(data["profiles"]["balanced_defi"]["agent_api_policy"])
                with tempfile.TemporaryDirectory() as tmp:
                    path = Path(tmp) / "mapping.json"
                    path.write_text(json.dumps(data), encoding="utf-8")
                    with mock.patch("src.policy_mapping.MAPPING_PATH", path):
                        with self.assertRaises(PolicyMappingError):
                            load_mapping()

    def test_profile_drift_fails_closed(self):
        data = load_mapping()
        data["profiles"].pop("demo_fast")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mapping.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            with mock.patch("src.policy_mapping.MAPPING_PATH", path):
                with self.assertRaises(PolicyMappingError):
                    load_mapping()

    def test_malformed_json_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mapping.json"
            path.write_text("{not json", encoding="utf-8")
            with mock.patch("src.policy_mapping.MAPPING_PATH", path):
                with self.assertRaises(PolicyMappingError):
                    load_mapping()


if __name__ == "__main__":
    unittest.main()
