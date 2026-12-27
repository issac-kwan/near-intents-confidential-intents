"""Unit tests for strict Intent validation (src/models.py)."""
from __future__ import annotations

import unittest
from decimal import Decimal

from src.models import Intent, IntentError, validate_intent


def payload(**overrides):
    data = {"from_token": "USDC", "to_token": "BNB", "amount": "100"}
    data.update(overrides)
    return data


class ModelValidationTests(unittest.TestCase):
    def test_valid_intent_applies_documented_defaults(self):
        intent = validate_intent(payload())
        self.assertEqual(intent.from_token, "USDC")
        self.assertEqual(intent.to_token, "BNB")
        self.assertEqual(intent.amount, "100")
        self.assertEqual(intent.privacy_level, "standard")
        self.assertEqual(intent.max_slippage_bps, 50)
        self.assertEqual(intent.deadline_sec, 300)
        self.assertEqual(intent.notes, "")
        self.assertEqual(intent.to_dict()["amount"], "100")

    def test_amount_accepts_commas_numeric_strings_and_leading_decimal(self):
        self.assertEqual(validate_intent(payload(amount="1,250.5")).amount, "1250.5")
        self.assertEqual(validate_intent(payload(amount=".5")).amount, "0.5")
        self.assertEqual(validate_intent(payload(amount=75)).amount, "75")
        self.assertEqual(validate_intent(payload(amount=0.25)).amount, "0.25")

    def test_amount_rejects_invalid_values(self):
        bad_values = [
            True, False, None, "", 0, -1, "-5", "0", "NaN", "Infinity",
            "abc", [], {}, float("nan"), float("inf"),
            "1e999999999", "1e-999999999", "1e19", "0." + "0" * 40 + "1",
        ]
        for value in bad_values:
            with self.subTest(value=value):
                with self.assertRaises(IntentError):
                    validate_intent(payload(amount=value))

    def test_missing_required_fields_rejected(self):
        for field in ("from_token", "to_token", "amount"):
            data = payload()
            data.pop(field)
            with self.subTest(field=field), self.assertRaises(IntentError):
                validate_intent(data)
        with self.assertRaises(IntentError):
            validate_intent(["not", "a", "dict"])

    def test_same_from_and_to_token_rejected_case_insensitively(self):
        with self.assertRaises(IntentError):
            validate_intent(payload(from_token="USDC", to_token=" usdc "))

    def test_privacy_level_validation(self):
        for level in ("standard", "high", "maximum"):
            with self.subTest(level=level):
                self.assertEqual(validate_intent(payload(privacy_level=level)).privacy_level, level)
        for value in ("", "secret", "MAXIMUM", 2, None):
            if value in ("", None):
                # absent/empty applies the documented default
                self.assertEqual(validate_intent(payload(privacy_level=value)).privacy_level, "standard")
            else:
                with self.subTest(value=value), self.assertRaises(IntentError):
                    validate_intent(payload(privacy_level=value))

    def test_bounded_integer_fields(self):
        intent = validate_intent(payload(max_slippage_bps="100", deadline_sec="60"))
        self.assertEqual(intent.max_slippage_bps, 100)
        self.assertEqual(intent.deadline_sec, 60)
        for field, values in {
            "max_slippage_bps": [-1, 10_001, True, "abc", 1.5],
            "deadline_sec": [0, 86_401, False, "abc", 1.5],
        }.items():
            for value in values:
                with self.subTest(field=field, value=value), self.assertRaises(IntentError):
                    validate_intent(payload(**{field: value}))

    def test_notes_validation(self):
        self.assertEqual(validate_intent(payload(notes="x" * 500)).notes, "x" * 500)
        with self.assertRaises(IntentError):
            validate_intent(payload(notes="x" * 501))
        with self.assertRaises(IntentError):
            validate_intent(payload(notes=123))
        with self.assertRaises(IntentError):
            validate_intent(payload(notes=["a"]))

    def test_decimal_places(self):
        intent = validate_intent(payload(amount="123.4500"))
        self.assertEqual(intent.amount_decimal, Decimal("123.4500"))
        self.assertEqual(intent.decimal_places(), 4)  # literal precision is preserved
        self.assertEqual(validate_intent(payload(amount="123.45")).decimal_places(), 2)
        self.assertEqual(Intent("USDC", "BNB", "100").decimal_places(), 0)


if __name__ == "__main__":
    unittest.main()
