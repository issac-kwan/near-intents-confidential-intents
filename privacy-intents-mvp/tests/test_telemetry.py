"""Unit tests for centralized redaction (src/telemetry.py)."""
from __future__ import annotations

import copy
import json
import unittest

from src import telemetry

SAMPLES = {
    "secret_key": "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    "github_token": "ghp_abcdefghijklmnopqrstuvwxyz123456",
    "grant_token": "ngt_abcdefghijklmnopqrstuvwxyz123456",
    "near_private_key": "ed25519:" + "A" * 44,
    "bearer_token": "Bearer abcdefghijklmnopqrstuvwxyz123456",
    "credential_assignment": "api_key=abcdefghijklmnopqrstuvwxyz123456",
    "transaction_hash": "0x" + "ab" * 32,
    "evm_wallet_address": "0x" + "cd" * 20,
    "near_account": "alice.near",
    "email": "alice@example.com",
    "phone_number": "+1 4155552671",
    "long_digit_string": "4111111111111111",
    "identifying_amount": "123.45678",
}

SAFE_STRINGS = [
    "Swap 100 USDC to BNB privately",
    "2026-12-27T13:27:33.123456+00:00",
    "version 1.2.3 ready",
    "plain prose with no sensitive data",
    "",
]


class TelemetryTests(unittest.TestCase):
    def test_every_sensitive_category_is_detected_and_redacted(self):
        for category, sample in SAMPLES.items():
            with self.subTest(category=category):
                detected = telemetry.find_sensitive(sample)
                self.assertIn(category, detected)
                cleaned = telemetry.redact_text(sample)
                self.assertEqual(telemetry.find_sensitive(cleaned), [])
                self.assertNotIn(sample, cleaned)

    def test_additional_credential_key_names_are_redacted(self):
        for sample in (
            "token=abcdefghijklmnopqrstuvwxyz123456",
            "refresh_token: abcdefghijklmnopqrstuvwxyz123456",
            "password = 'abcdefghijklmnopqrstuvwxyz123456'",
            "private_key=abcdefghijklmnopqrstuvwxyz123456",
            "secret: abcdefghijklmnopqrstuvwxyz123456",
        ):
            with self.subTest(sample=sample):
                self.assertIn("credential_assignment", telemetry.find_sensitive(sample))
                self.assertEqual(telemetry.find_sensitive(telemetry.redact_text(sample)), [])

    def test_amount_rounding_and_timestamp_preservation(self):
        self.assertEqual(telemetry.redact_text("123.45678"), "123.46(redacted)")
        self.assertEqual(telemetry.redact_text("1.235"), "1.24(redacted)")
        timestamp = "2026-12-27T13:27:33.123456+00:00"
        self.assertEqual(telemetry.redact_text(timestamp), timestamp)
        self.assertEqual(telemetry.find_sensitive(timestamp), [])

    def test_safe_strings_are_untouched(self):
        for text in SAFE_STRINGS:
            with self.subTest(text=text):
                self.assertEqual(telemetry.redact_text(text), text)
                self.assertEqual(telemetry.find_sensitive(text), [])

    def test_redact_recurses_and_does_not_mutate_input(self):
        original = {
            "email": "alice@example.com",
            "nested": [{"amount": "123.45678"}, ("alice.near",), 42, None],
        }
        snapshot = copy.deepcopy(original)
        redacted = telemetry.redact(original)
        self.assertEqual(original, snapshot)
        self.assertEqual(redacted["email"], "[email_redacted]")
        self.assertEqual(redacted["nested"][0]["amount"], "123.46(redacted)")
        self.assertEqual(redacted["nested"][1][0], "[near_account_redacted]")
        self.assertEqual(redacted["nested"][2], 42)
        self.assertIsNone(redacted["nested"][3])
        self.assertEqual(
            telemetry.find_sensitive(json.dumps(redacted, ensure_ascii=False)), []
        )

    def test_redact_handles_non_strings_and_empty(self):
        self.assertEqual(telemetry.redact_text(""), "")
        self.assertEqual(telemetry.redact([]), [])
        self.assertEqual(telemetry.redact(123), 123)
        self.assertEqual(telemetry.find_sensitive(""), [])


if __name__ == "__main__":
    unittest.main()
