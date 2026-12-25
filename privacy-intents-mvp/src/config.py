"""Central configuration.

Every value has a safe default so the MVP runs with no .env file, no API keys
and no network access. Values found in `privacy-intents-mvp/.env` (if present)
override the defaults; real environment variables override .env values.
"""
from __future__ import annotations

import os
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader (os.environ wins over the file, file wins over code defaults)."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(Path(__file__).resolve().parents[1] / ".env")


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


# ── User-set safety limits (Firewall / Validator) ─────────────────────────────
USER_MAX_TRADE_USD: float = _float("USER_MAX_TRADE_USD", 1000.0)
USER_MAX_SLIPPAGE_BPS: int = _int("USER_MAX_SLIPPAGE_BPS", 300)
MAX_FEE_BPS: int = _int("MAX_FEE_BPS", 100)

# ── Firewall decision thresholds (risk score 0-100) ───────────────────────────
WARN_THRESHOLD: int = _int("FIREWALL_WARN_THRESHOLD", 25)
BLOCK_THRESHOLD: int = _int("FIREWALL_BLOCK_THRESHOLD", 60)

# ── Planner defaults (documented; applied only when the user omits a value) ───
DEFAULT_PRIVACY_LEVEL = "standard"
DEFAULT_MAX_SLIPPAGE_BPS: int = _int("DEFAULT_MAX_SLIPPAGE_BPS", 50)
DEFAULT_DEADLINE_SEC: int = _int("DEFAULT_DEADLINE_SEC", 300)
NOTES_MAX_LENGTH: int = 500

# ── Validator price sanity check (opt-in; read-only, mock fallback offline) ───
PRICE_SANITY_CHECK: bool = os.environ.get("QUOTE_PRICE_CHECK", "").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)
