"""Map local policy profiles to real NEAR Agent API policy objects.

`config/policies.json` is the local firewall/validator policy-as-code source of
truth. `config/agent_api_policy_mapping.json` translates each local profile
into the real Agent API ``Policy`` schema (actions, assets, per-transaction
atomic limits, budgets, max actions/hour, owner approval, timelock, and the
confidential balance route) so an operator can apply equivalent server-side
guardrails when creating or updating an agent.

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

MAPPING_PATH = Path(__file__).resolve().parents[1] / "config" / "agent_api_policy_mapping.json"
_ATOMIC_RE = re.compile(r"^[0-9]+$")


class PolicyMappingError(ValueError):
    """Raised when the documented mapping is malformed or out of sync."""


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
    local_profiles = set(config.available_profiles())
    mapped_profiles = set(data["profiles"])
    if mapped_profiles != local_profiles:
        missing = sorted(local_profiles - mapped_profiles)
        extra = sorted(mapped_profiles - local_profiles)
        raise PolicyMappingError(
            f"profile mismatch between policies.json and mapping (missing={missing}, extra={extra})"
        )
    for name, entry in data["profiles"].items():
        if not isinstance(entry, dict):
            raise PolicyMappingError(f"{name}: mapping entry must be an object")
        _validate_policy(name, entry.get("agent_api_policy"))
    return data


def get_agent_api_policy(profile: str) -> dict:
    """Return a defensive copy of one profile's proposed Agent API policy."""
    data = load_mapping()
    try:
        return copy.deepcopy(data["profiles"][profile]["agent_api_policy"])
    except KeyError as exc:
        raise PolicyMappingError(f"unknown profile {profile!r}") from exc
