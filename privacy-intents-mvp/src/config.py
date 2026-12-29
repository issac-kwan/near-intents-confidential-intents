"""Central configuration + policy-as-code profiles.

Every value has a safe default so the MVP runs with no .env file, no API keys
and no network access (mock mode). Three swappable profiles live in
config/policies.json and are selected with `set_profile(name)` or, for an
isolated per-request override, `policy_context(name)`:

  - CLI:      run_demo.py --policy strict_paranoid / evals/run_evals.py --policy …
  - API/UI:   run_pipeline(user_input, policy="strict_paranoid")
  - Program:  with config.policy_context("strict_paranoid"): ...

Precedence:
  1. A named policy profile is authoritative for its own thresholds.
  2. Ambient/unprefixed environment variables (for example MAX_FEE_BPS in a
     local .env) do NOT silently override a profile. This keeps profiles
     reproducible across machines and prevents a stale .env from weakening a
     stricter policy.
  3. Explicit deployment overrides must be namespaced as
     `MVP_POLICY_<SETTING>` (for example `MVP_POLICY_MAX_FEE_BPS=50`). They
     still win over the profile and are opt-in by name.

Per-request policy settings live in a ContextVar, so concurrent requests with
different profiles cannot race through process-global state.
"""
from __future__ import annotations

import json
import math
import os
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader.

    ``os.environ`` wins over the file. Policy profile thresholds do NOT read
    unprefixed keys from either source; only explicit ``MVP_POLICY_*``
    deployment overrides are honored (see module docstring).
    """
    if not path.is_file():
        return
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        # A mounted .env may be unreadable by the container user; deployment
        # env vars (e.g. Compose env_file) still provide the same values.
        return
    for raw in text.splitlines():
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

# Explicit deployment overrides use this namespace, e.g. MVP_POLICY_MAX_FEE_BPS.
DEPLOYMENT_OVERRIDE_PREFIX = "MVP_POLICY_"

# Profile setting -> (module attribute, namespaced env suffix, parser).
_PROFILE_SETTINGS = {
    "user_max_trade_usd": ("USER_MAX_TRADE_USD", "USER_MAX_TRADE_USD", float),
    "user_max_slippage_bps": ("USER_MAX_SLIPPAGE_BPS", "USER_MAX_SLIPPAGE_BPS", int),
    "max_fee_bps": ("MAX_FEE_BPS", "MAX_FEE_BPS", int),
    "firewall_warn_threshold": ("WARN_THRESHOLD", "FIREWALL_WARN_THRESHOLD", int),
    "firewall_block_threshold": ("BLOCK_THRESHOLD", "FIREWALL_BLOCK_THRESHOLD", int),
}

_POLICY_DEFAULTS: dict[str, object] = {
    "USER_MAX_TRADE_USD": 1000.0,
    "USER_MAX_SLIPPAGE_BPS": 300,
    "MAX_FEE_BPS": 100,
    "WARN_THRESHOLD": 25,
    "BLOCK_THRESHOLD": 60,
    "MIN_PRIVACY_RATING": None,
    "ROUND_AMOUNT_DECIMALS": 2,
    "REQUIRE_MANUAL_WARN_APPROVAL": False,
    "HARD_BLOCK_FLAGS": ("prompt_injection", "malformed_intent", "internal_error"),
}

POLICY_ATTRS = tuple(_POLICY_DEFAULTS)


@dataclass(frozen=True)
class PolicySettings:
    """Immutable snapshot of one profile (plus optional deployment overrides)."""

    profile: str
    USER_MAX_TRADE_USD: float
    USER_MAX_SLIPPAGE_BPS: int
    MAX_FEE_BPS: int
    WARN_THRESHOLD: int
    BLOCK_THRESHOLD: int
    MIN_PRIVACY_RATING: int | None
    ROUND_AMOUNT_DECIMALS: int
    REQUIRE_MANUAL_WARN_APPROVAL: bool
    HARD_BLOCK_FLAGS: tuple[str, ...]


def _settings_for(name: str, *, allow_env_overrides: bool = True) -> PolicySettings:
    if name not in _PROFILES:
        raise ValueError(
            f"unknown profile {name!r}; available: {', '.join(sorted(_PROFILES)) or '(none)'}"
        )
    profile = _PROFILES[name]
    values = dict(_POLICY_DEFAULTS)

    for key, (attr, _env_suffix, parser) in _PROFILE_SETTINGS.items():
        if key not in profile:
            continue
        try:
            parsed = parser(profile[key])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"profile {name!r} has an invalid {key!r} value") from exc
        if attr == "USER_MAX_TRADE_USD" and not math.isfinite(parsed):
            raise ValueError(f"profile {name!r} has a non-finite {key!r} value")
        values[attr] = parsed

    try:
        min_privacy = profile.get("min_privacy_rating")
        values["MIN_PRIVACY_RATING"] = None if min_privacy is None else int(min_privacy)
        values["ROUND_AMOUNT_DECIMALS"] = int(profile.get("round_amount_decimals", 2))
        values["REQUIRE_MANUAL_WARN_APPROVAL"] = bool(
            profile.get("require_manual_warn_approval", False)
        )
        values["HARD_BLOCK_FLAGS"] = tuple(
            profile.get("hard_block_flags", _POLICY_DEFAULTS["HARD_BLOCK_FLAGS"])
        )
    except (TypeError, ValueError) as exc:
        raise ValueError(f"profile {name!r} has an invalid privacy setting") from exc

    # Deployment overrides are explicit and namespaced; unprefixed ambient env
    # vars are intentionally ignored so a profile is reproducible everywhere.
    if allow_env_overrides:
        for _key, (attr, env_suffix, parser) in _PROFILE_SETTINGS.items():
            env_name = DEPLOYMENT_OVERRIDE_PREFIX + env_suffix
            if env_name not in os.environ:
                continue
            try:
                parsed = parser(os.environ[env_name])
            except (TypeError, ValueError):
                continue  # tolerant: keep the profile value if malformed
            if attr == "USER_MAX_TRADE_USD" and not math.isfinite(parsed):
                continue
            values[attr] = parsed

    return PolicySettings(profile=name, **values)  # type: ignore[arg-type]


_base_settings: PolicySettings = _settings_for(DEFAULT_PROFILE)
_policy_override: ContextVar[PolicySettings | None] = ContextVar(
    "policy_settings", default=None
)


def _current_settings() -> PolicySettings:
    return _policy_override.get() or _base_settings


def __getattr__(name: str) -> object:
    """Resolve policy attributes dynamically (context override first)."""
    if name in POLICY_ATTRS:
        return getattr(_current_settings(), name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def current_settings() -> PolicySettings:
    """Return the effective immutable settings for the current context."""
    return _current_settings()


def available_profiles() -> dict[str, str]:
    """name -> description for every profile in config/policies.json."""
    return {name: profile.get("description", "") for name, profile in _PROFILES.items()}


def active_profile() -> str:
    return _current_settings().profile


def set_profile(name: str, *, allow_env_overrides: bool = True) -> str:
    """Set the process-default profile.

    Ambient unprefixed env vars never override a profile; only explicit
    `MVP_POLICY_*` deployment overrides do (and only while
    `allow_env_overrides` is true).
    """
    global _base_settings
    settings = _settings_for(name, allow_env_overrides=allow_env_overrides)
    _base_settings = settings
    return name


@contextmanager
def policy_context(name: str, *, allow_env_overrides: bool = True) -> Iterator[PolicySettings]:
    """Temporarily apply a profile to the current context only (thread-safe)."""
    settings = _settings_for(name, allow_env_overrides=allow_env_overrides)
    token = _policy_override.set(settings)
    try:
        yield settings
    finally:
        _policy_override.reset(token)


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
