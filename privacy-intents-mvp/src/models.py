"""Strict data models shared by every agent.

The `Intent` is the contract between the Planner, the Firewall and the Quote
Validator. Validation is intentionally strict and fail-closed: an invalid or
incomplete intent must never reach the quote/submit stage.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation

from src.config import (
    DEFAULT_DEADLINE_SEC,
    DEFAULT_MAX_SLIPPAGE_BPS,
    DEFAULT_PRIVACY_LEVEL,
    NOTES_MAX_LENGTH,
)
from src.token_catalog import (
    DEFAULT_CHAINS,
    TokenCatalogError,
    canonicalize_known,
    normalize_chain,
    resolve_chain,
)

PRIVACY_LEVELS = ("standard", "high", "maximum")


class IntentError(ValueError):
    """Raised when an intent fails strict validation."""


def _canonical_amount(value: object) -> Decimal:
    if isinstance(value, bool):
        raise IntentError("amount must be a positive number")
    if isinstance(value, int):
        amount = Decimal(value)
    elif isinstance(value, float):
        amount = Decimal(str(value))
    elif isinstance(value, str):
        try:
            amount = Decimal(value.replace(",", "").strip())
        except InvalidOperation as exc:
            raise IntentError(f"amount is not a valid number: {value!r}") from exc
    else:
        raise IntentError("amount must be a number or a numeric string")
    if not amount.is_finite() or amount <= 0:
        raise IntentError("amount must be a positive number")
    # Bound magnitude and scale so extreme exponents (e.g. "1e999999999")
    # cannot blow up Decimal formatting or produce absurd intents.
    if not (-18 <= amount.adjusted() <= 18):
        raise IntentError("amount is outside the supported range")
    return amount


def _bounded_int(data: dict, field: str, default: int, low: int, high: int) -> int:
    value = data.get(field, default)
    if value is None or value == "":
        value = default
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise IntentError(f"{field} must be an integer")
    try:
        value = int(value)
    except (TypeError, ValueError) as exc:
        raise IntentError(f"{field} must be an integer") from exc
    if not low <= value <= high:
        raise IntentError(f"{field} must be between {low} and {high}")
    return value


def _validate_chain(token: str, value: object, field: str) -> str:
    """Validate/normalise one chain field against the token's verified chains.

    Known tokens get their documented default chain when omitted; an explicit
    chain must be a known network AND one the token has a verified preflight
    asset on (fail closed — never silently switch chains or accept a chain the
    token cannot be routed on).
    """
    known_token = canonicalize_known(token) is not None
    if value is None or (isinstance(value, str) and not value.strip()):
        if known_token:
            return DEFAULT_CHAINS[canonicalize_known(token) or token.upper()]
        return ""
    if not isinstance(value, str):
        raise IntentError(f"{field} must be a string")
    normalized = normalize_chain(value)
    if normalized is None:
        raise IntentError(
            f"{field} is not a supported chain: {value!r}; supported chains: "
            "bsc, base, near, eth, btc, sol"
        )
    if known_token:
        try:
            return resolve_chain(token, normalized)
        except TokenCatalogError as exc:
            raise IntentError(str(exc)) from exc
    return normalized


@dataclass
class Intent:
    from_token: str
    to_token: str
    amount: str  # canonical decimal string, e.g. "100" or "0.5"
    privacy_level: str = DEFAULT_PRIVACY_LEVEL
    max_slippage_bps: int = DEFAULT_MAX_SLIPPAGE_BPS
    deadline_sec: int = DEFAULT_DEADLINE_SEC
    notes: str = ""
    from_chain: str = ""  # canonical chain id, e.g. "base" | "bsc"
    to_chain: str = ""  # canonical chain id, e.g. "bsc"

    def to_dict(self) -> dict:
        return asdict(self)

    @property
    def amount_decimal(self) -> Decimal:
        return Decimal(self.amount)

    def decimal_places(self) -> int:
        exponent = self.amount_decimal.as_tuple().exponent
        return max(0, -exponent)


def validate_intent(data: object) -> Intent:
    """Strictly validate and normalise an intent dict. Raises IntentError.

    Required: from_token, to_token, amount. Documented defaults are applied for
    privacy_level, max_slippage_bps, deadline_sec and notes when absent, but any
    value that IS present must be valid.
    """
    if not isinstance(data, dict):
        raise IntentError("intent must be a JSON object")

    missing = [f for f in ("from_token", "to_token", "amount") if data.get(f) in (None, "")]
    if missing:
        raise IntentError("missing required field(s): " + ", ".join(missing))

    # Canonicalise known symbols/aliases (e.g. WBNB → BNB); unknown tokens are
    # kept verbatim so the Firewall can still flag them as unsupported_token.
    from_raw = str(data["from_token"]).strip()
    to_raw = str(data["to_token"]).strip()
    from_token = canonicalize_known(from_raw) or from_raw
    to_token = canonicalize_known(to_raw) or to_raw
    if from_token.upper() == to_token.upper():
        raise IntentError("from_token and to_token must differ")

    from_chain = _validate_chain(from_token, data.get("from_chain"), "from_chain")
    to_chain = _validate_chain(to_token, data.get("to_chain"), "to_chain")

    amount = _canonical_amount(data["amount"])

    privacy_level = data.get("privacy_level") or DEFAULT_PRIVACY_LEVEL
    if privacy_level not in PRIVACY_LEVELS:
        raise IntentError(f"privacy_level must be one of: {', '.join(PRIVACY_LEVELS)}")

    max_slippage_bps = _bounded_int(data, "max_slippage_bps", DEFAULT_MAX_SLIPPAGE_BPS, 0, 10_000)
    deadline_sec = _bounded_int(data, "deadline_sec", DEFAULT_DEADLINE_SEC, 1, 86_400)

    notes = data.get("notes") or ""
    if not isinstance(notes, str):
        raise IntentError("notes must be a string")
    if len(notes) > NOTES_MAX_LENGTH:
        raise IntentError(f"notes must be at most {NOTES_MAX_LENGTH} characters")

    return Intent(
        from_token=from_token,
        to_token=to_token,
        amount=format(amount, "f"),
        privacy_level=privacy_level,
        max_slippage_bps=max_slippage_bps,
        deadline_sec=deadline_sec,
        notes=notes,
        from_chain=from_chain,
        to_chain=to_chain,
    )
