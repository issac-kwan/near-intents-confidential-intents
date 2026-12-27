"""Central configuration + policy-as-code profiles.

Every value has a safe default so the MVP runs with no .env file, no API keys
and no network access (mock mode). Three swappable profiles live in
config/policies.json and are selected with `set_profile(name)`:

  - CLI:      run_demo.py --policy strict_paranoid / evals/run_evals.py --policy …
  - API/UI:   run_pipeline(user_input, policy="strict_paranoid")
  - Program:  src.config.set_profile("strict_paranoid")

Precedence: profile values < explicit environment variables (from `.env` or
the shell), so a hardened deployment can still override a profile.
"""
from __future__ import annotations

import json
import os
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader (os.environ wins over the file, file wins over profiles)."""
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


_ROOT = Path(__file__).resolve().parents[1]
POLICIES_PATH = _ROOT / "config" / "policies.json"

try:
    _PROFILES: dict = json.loads(POLICIES_PATH.read_text(encoding="utf-8"))["profiles"]
except (FileNotFoundError, KeyError):
    _PROFILES = {}

DEFAULT_PROFILE = "balanced_defi"
_active_profile = DEFAULT_PROFILE

# Profile setting -> (module attribute, env variable, parser). Threshold names
# differ between the profile keys/env vars (firewall_*) and module attributes
# (WARN_THRESHOLD / BLOCK_THRESHOLD), so both names are explicit.
_PROFILE_SETTINGS = {
    "user_max_trade_usd": ("USER_MAX_TRADE_USD", "USER_MAX_TRADE_USD", float),
    "user_max_slippage_bps": ("USER_MAX_SLIPPAGE_BPS", "USER_MAX_SLIPPAGE_BPS", int),
    "max_fee_bps": ("MAX_FEE_BPS", "MAX_FEE_BPS", int),
    "firewall_warn_threshold": ("WARN_THRESHOLD", "FIREWALL_WARN_THRESHOLD", int),
    "firewall_block_threshold": ("BLOCK_THRESHOLD", "FIREWALL_BLOCK_THRESHOLD", int),
}

# ── Effective settings (mutated by set_profile; read at call time) ────────────
USER_MAX_TRADE_USD: float = 1000.0
USER_MAX_SLIPPAGE_BPS: int = 300
MAX_FEE_BPS: int = 100
WARN_THRESHOLD: int = 25
BLOCK_THRESHOLD: int = 60
MIN_PRIVACY_RATING: int | None = None  # Quote Validator floor (None = intent-driven)
ROUND_AMOUNT_DECIMALS: int = 2  # sanitizer amount rounding
REQUIRE_MANUAL_WARN_APPROVAL: bool = False
HARD_BLOCK_FLAGS: tuple[str, ...] = ("prompt_injection", "malformed_intent", "internal_error")


def available_profiles() -> dict[str, str]:
    """name -> description for every profile in config/policies.json."""
    return {name: profile.get("description", "") for name, profile in _PROFILES.items()}


def active_profile() -> str:
    return _active_profile


def set_profile(name: str, *, allow_env_overrides: bool = True) -> str:
    """Activate a policy profile. Explicit environment variables still win."""
    if name not in _PROFILES:
        raise ValueError(
            f"unknown profile {name!r}; available: {', '.join(sorted(_PROFILES)) or '(none)'}"
        )
    profile = _PROFILES[name]
    globals()["_active_profile"] = name

    for key, (attr, env_name, parser) in _PROFILE_SETTINGS.items():
        if key in profile:
            globals()[attr] = parser(profile[key])
        if allow_env_overrides and env_name in os.environ:
            # Tolerant: keep the current (profile) value if the env string is malformed.
            fallback = globals()[attr]
            try:
                globals()[attr] = parser(os.environ[env_name])
            except (TypeError, ValueError):
                globals()[attr] = fallback

    globals()["MIN_PRIVACY_RATING"] = profile.get("min_privacy_rating")
    globals()["ROUND_AMOUNT_DECIMALS"] = int(profile.get("round_amount_decimals", 2))
    globals()["REQUIRE_MANUAL_WARN_APPROVAL"] = bool(
        profile.get("require_manual_warn_approval", False)
    )
    globals()["HARD_BLOCK_FLAGS"] = tuple(
        profile.get("hard_block_flags", ["prompt_injection", "malformed_intent", "internal_error"])
    )
    return name


# ── Planner defaults (documented; applied only when the user omits a value) ───
DEFAULT_PRIVACY_LEVEL = "standard"
DEFAULT_MAX_SLIPPAGE_BPS: int = _int("DEFAULT_MAX_SLIPPAGE_BPS", 50)
DEFAULT_DEADLINE_SEC: int = _int("DEFAULT_DEADLINE_SEC", 300)
NOTES_MAX_LENGTH: int = 500

# ── Validator price sanity check (opt-in; read-only, mock fallback offline) ────
PRICE_SANITY_CHECK: bool = os.environ.get("QUOTE_PRICE_CHECK", "").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)

# Boot with the default profile (env overrides applied on top).
set_profile(DEFAULT_PROFILE)
