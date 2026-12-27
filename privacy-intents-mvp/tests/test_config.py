"""Unit tests for policy-as-code profiles and env precedence (src/config.py)."""
from __future__ import annotations

import os
import unittest

from src import config

ENV_KEYS = [
    "USER_MAX_TRADE_USD",
    "USER_MAX_SLIPPAGE_BPS",
    "MAX_FEE_BPS",
    "FIREWALL_WARN_THRESHOLD",
    "FIREWALL_BLOCK_THRESHOLD",
]


class ConfigProfileTests(unittest.TestCase):
    def setUp(self):
        self._saved_env = {key: os.environ.get(key) for key in ENV_KEYS}
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        config.set_profile("balanced_defi")

    def tearDown(self):
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        config.set_profile("balanced_defi")

    def test_default_profile_is_balanced_defi(self):
        self.assertEqual(config.DEFAULT_PROFILE, "balanced_defi")
        config.set_profile("balanced_defi")
        self.assertEqual(config.active_profile(), "balanced_defi")
        self.assertEqual(config.USER_MAX_TRADE_USD, 1000.0)
        self.assertEqual(config.USER_MAX_SLIPPAGE_BPS, 300)
        self.assertEqual(config.MAX_FEE_BPS, 100)
        self.assertEqual(config.WARN_THRESHOLD, 25)
        self.assertEqual(config.BLOCK_THRESHOLD, 60)
        self.assertIsNone(config.MIN_PRIVACY_RATING)
        self.assertFalse(config.REQUIRE_MANUAL_WARN_APPROVAL)

    def test_all_profiles_available(self):
        self.assertEqual(
            set(config.available_profiles()),
            {"strict_paranoid", "balanced_defi", "demo_fast"},
        )

    def test_strict_paranoid_settings(self):
        config.set_profile("strict_paranoid")
        self.assertEqual(config.USER_MAX_SLIPPAGE_BPS, 100)
        self.assertEqual(config.MAX_FEE_BPS, 50)
        self.assertEqual(config.WARN_THRESHOLD, 10)
        self.assertEqual(config.BLOCK_THRESHOLD, 40)
        self.assertEqual(config.MIN_PRIVACY_RATING, 5)
        self.assertEqual(config.ROUND_AMOUNT_DECIMALS, 2)
        self.assertTrue(config.REQUIRE_MANUAL_WARN_APPROVAL)
        self.assertIn("prompt_injection", config.HARD_BLOCK_FLAGS)

    def test_demo_fast_hard_blocks_pii_notes(self):
        config.set_profile("demo_fast")
        self.assertEqual(config.USER_MAX_TRADE_USD, 10000.0)
        self.assertEqual(config.MIN_PRIVACY_RATING, 2)
        self.assertFalse(config.REQUIRE_MANUAL_WARN_APPROVAL)
        self.assertIn("notes_pii", config.HARD_BLOCK_FLAGS)
        self.assertIn("prompt_injection", config.HARD_BLOCK_FLAGS)

    def test_unknown_profile_raises(self):
        with self.assertRaises(ValueError):
            config.set_profile("does_not_exist")

    def test_env_override_wins_over_profile(self):
        os.environ["MAX_FEE_BPS"] = "7"
        os.environ["USER_MAX_TRADE_USD"] = "42.5"
        config.set_profile("balanced_defi")
        self.assertEqual(config.MAX_FEE_BPS, 7)
        self.assertEqual(config.USER_MAX_TRADE_USD, 42.5)

    def test_invalid_env_override_falls_back_to_profile(self):
        os.environ["MAX_FEE_BPS"] = "not-a-number"
        os.environ["FIREWALL_WARN_THRESHOLD"] = "NaN"
        config.set_profile("balanced_defi")
        self.assertEqual(config.MAX_FEE_BPS, 100)
        self.assertEqual(config.WARN_THRESHOLD, 25)

    def test_allow_env_overrides_false_ignores_env(self):
        os.environ["MAX_FEE_BPS"] = "7"
        config.set_profile("balanced_defi", allow_env_overrides=False)
        self.assertEqual(config.MAX_FEE_BPS, 100)


if __name__ == "__main__":
    unittest.main()
