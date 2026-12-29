"""Map local policy profiles to real NEAR Agent API policy objects.

`config/policies.json` is the local firewall/validator policy-as-code source of
truth. `config/agent_api_policy_mapping.json` translates each local profile
into the real Agent API ``Policy`` schema (actions, assets, per-transaction
atomic limits, budgets, max actions/hour, owner approval, timelock, and the
confidential balance route) so an operator can apply equivalent server-side
guardrails when creating or updating an agent.

Each profile also carries a ``bsc_recommended`` block: the verified BNB Chain /
BSC asset allowlist (USDT, USDC, BNB), the profile's BSC slippage default/cap
and the mandatory ``confidential: true`` requirement. It is a documentation
sub-policy for operators who want the agent to trade only on BNB Chain.

The Python MVP only loads and validates this mapping. It never creates, signs
or applies a live policy and never calls a write endpoint.
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

from src import config
from src.agent_api_adapter import TOKEN_REGISTRY

BASE_DIR = Path(__file__).resolve().parents[1]
MAPPING_PATH = BASE_DIR / "config" / "agent_api_policy_mapping.json"
POLICIES_PATH = BASE_DIR / "config" / "policies.json"
_ATOMIC_RE = re.compile(r"^[0-9]+$")
BSC_ASSET_IDS = frozenset(
    meta["asset_id"] for meta in TOKEN_REGISTRY.values() if meta["blockchain"] == "bsc"
)


class PolicyMappingError(ValueError):
    """Raised when the documented mapping is malformed or out of sync."""


def _load_local_profiles() -> dict:
    try:
        data = json.loads(POLICIES_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise PolicyMappingError(f"could not read local policies: {exc}") from exc
    profiles = data.get("profiles") if isinstance(data, dict) else None
    if not isinstance(profiles, dict):
        raise PolicyMappingError("local policies must contain a profiles object")
    return profiles


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _validate_bsc_recommended(
    profile: str,
    block: object,
    allowed_assets: list,
    local_profile: dict,
) -> None:
    if not isinstance(block, dict):
        raise PolicyMappingError(f"{profile}: bsc_recommended must be an object")
    if block.get("confidential") is not True:
        raise PolicyMappingError(f"{profile}: bsc_recommended.confidential must be true")
    if block.get("swap_only") is not True:
        raise PolicyMappingError(f"{profile}: bsc_recommended.swap_only must be true")
    assets = block.get("assets")
    if (
        not isinstance(assets, list)
        or not assets
        or not all(isinstance(item, str) and item in BSC_ASSET_IDS for item in assets)
        or len(set(assets)) != len(assets)
    ):
        raise PolicyMappingError(
            f"{profile}: bsc_recommended.assets must be a non-empty unique list of verified BSC asset IDs"
        )
    if not set(assets) <= set(allowed_assets):
        raise PolicyMappingError(
            f"{profile}: bsc_recommended.assets must be a subset of the profile allowlist"
        )
    default_bps = block.get("default_slippage_bps")
    max_bps = block.get("max_slippage_bps")
    if not _is_int(default_bps) or not _is_int(max_bps):
        raise PolicyMappingError(f"{profile}: bsc_recommended slippage defaults must be integers")
    if not 0 <= default_bps <= max_bps <= 10_000:
        raise PolicyMappingError(
            f"{profile}: bsc_recommended requires 0 <= default_slippage_bps <= max_slippage_bps <= 10000"
        )
    local_cap = local_profile.get("user_max_slippage_bps")
    if max_bps != local_cap:
        raise PolicyMappingError(
            f"{profile}: bsc_recommended.max_slippage_bps must match policies.json "
            f"user_max_slippage_bps ({local_cap})"
        )
    routes = block.get("recommended_routes")
    if (
        not isinstance(routes, list)
        or not routes
        or not all(isinstance(route, str) and route for route in routes)
    ):
        raise PolicyMappingError(f"{profile}: bsc_recommended.recommended_routes must be a non-empty list")
    if block.get("verification") != "verified_preflight_asset_ids":
        raise PolicyMappingError(
            f"{profile}: bsc_recommended.verification must be 'verified_preflight_asset_ids'"
        )


def _validate_networks(data: dict) -> None:
    networks = data.get("networks")
    if not isinstance(networks, dict):
        raise PolicyMappingError("policy mapping must contain a networks object")
    bsc = networks.get("bsc")
    if not isinstance(bsc, dict):
        raise PolicyMappingError("policy mapping must document the bsc network")
    if bsc.get("label") != "BNB Chain (BSC)":
        raise PolicyMappingError("networks.bsc.label must be 'BNB Chain (BSC)'")
    if bsc.get("verification") != "verified_preflight":
        raise PolicyMappingError("networks.bsc.verification must be 'verified_preflight'")
    assets = bsc.get("assets")
    if (
        not isinstance(assets, dict)
        or not assets
        or not all(isinstance(v, str) and v in BSC_ASSET_IDS for v in assets.values())
        or set(assets.values()) != set(BSC_ASSET_IDS)
    ):
        raise PolicyMappingError("networks.bsc.assets must cover exactly the verified BSC asset IDs")


def _validate_policy(profile: str, policy: object) -> None:
    if not isinstance(policy, dict):
        raise PolicyMappingError(f"{profile}: agent_api_policy must be an object")
    if policy.get("frozen") is not False:
        raise PolicyMappingError(f"{profile}: frozen must be false")
    if policy.get("actions") != ["swap"]:
        raise PolicyMappingError(f"{profile}: actions must be swap-only")
    if policy.get("confidential") is not True:
        raise PolicyMappingError(f"{profile}: confidential must be true")
    if not isinstance(policy.get("owner_approval"), bool):
        raise PolicyMappingError(f"{profile}: owner_approval must be a boolean")

    asset_ids = {meta["asset_id"] for meta in TOKEN_REGISTRY.values()}
    assets = policy.get("assets")
    if (
        not isinstance(assets, list)
        or not assets
        or not all(isinstance(item, str) and item in asset_ids for item in assets)
        or len(set(assets)) != len(assets)
    ):
        raise PolicyMappingError(f"{profile}: assets must be a non-empty unique list of verified asset IDs")

    limits = policy.get("limits")
    per_tx = limits.get("per_transaction") if isinstance(limits, dict) else None
    if not isinstance(per_tx, dict) or set(per_tx) != set(assets):
        raise PolicyMappingError(f"{profile}: limits.per_transaction must cover exactly the allowed assets")
    for asset_id, amount in per_tx.items():
        if not isinstance(amount, str) or not _ATOMIC_RE.match(amount) or int(amount) <= 0:
            raise PolicyMappingError(f"{profile}: limit for {asset_id} must be a positive atomic string")

    max_actions = policy.get("max_actions_per_hour")
    if isinstance(max_actions, bool) or not isinstance(max_actions, int) or max_actions < 0:
        raise PolicyMappingError(f"{profile}: max_actions_per_hour must be a non-negative integer")

    destinations = policy.get("destinations")
    if not isinstance(destinations, dict) or destinations.get("mode") != "only" or destinations.get("list") != []:
        raise PolicyMappingError(f"{profile}: destinations must be an empty allowlist")

    budget = policy.get("budget")
    if not isinstance(budget, dict):
        raise PolicyMappingError(f"{profile}: budget must be an object")
    for key in ("daily_usd", "weekly_usd", "monthly_usd"):
        value = budget.get(key)
        if value is not None and (not isinstance(value, str) or not _ATOMIC_RE.match(value)):
            raise PolicyMappingError(f"{profile}: budget.{key} must be null or a numeric string")

    timelock = policy.get("timelock_ms")
    if isinstance(timelock, bool) or not isinstance(timelock, int) or timelock < 0:
        raise PolicyMappingError(f"{profile}: timelock_ms must be a non-negative integer")


def load_mapping() -> dict:
    """Load and validate the full mapping; fails closed on schema drift."""
    try:
        data = json.loads(MAPPING_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise PolicyMappingError(f"could not read policy mapping: {exc}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("profiles"), dict):
        raise PolicyMappingError("policy mapping must contain a profiles object")
    _validate_networks(data)
    local_policies = _load_local_profiles()
    local_profiles = set(config.available_profiles())
    mapped_profiles = set(data["profiles"])
    if mapped_profiles != local_profiles:
        missing = sorted(local_profiles - mapped_profiles)
        extra = sorted(mapped_profiles - local_profiles)
        raise PolicyMappingError(
            f"profile mismatch between policies.json and mapping (missing={missing}, extra={extra})"
        )
    if set(local_policies) != local_profiles:
        raise PolicyMappingError("config/policies.json changed while validating the mapping")
    for name, entry in data["profiles"].items():
        if not isinstance(entry, dict):
            raise PolicyMappingError(f"{name}: mapping entry must be an object")
        _validate_policy(name, entry.get("agent_api_policy"))
        _validate_bsc_recommended(
            name,
            entry.get("bsc_recommended"),
            entry["agent_api_policy"]["assets"],
            local_policies[name],
        )
    return data


def get_agent_api_policy(profile: str) -> dict:
    """Return a defensive copy of one profile's proposed Agent API policy."""
    data = load_mapping()
    try:
        return copy.deepcopy(data["profiles"][profile]["agent_api_policy"])
    except KeyError as exc:
        raise PolicyMappingError(f"unknown profile {profile!r}") from exc


def get_bsc_recommended(profile: str) -> dict:
    """Return the recommended BSC sub-policy (allowlist, slippage, confidential)."""
    data = load_mapping()
    try:
        return copy.deepcopy(data["profiles"][profile]["bsc_recommended"])
    except KeyError as exc:
        raise PolicyMappingError(f"unknown profile {profile!r}") from exc
