"""Read-only NEAR Intents Agent API adapter (dry quotes only).

This adapter talks to the real Agent API for public metadata and dry-run swap
previews:

    GET  /v1/network                     public
    GET  /v1/tokens                      public
    GET  /v1/whoami                      X-API-Key required
    POST /v1/agents/{agent_id}/swap      X-API-Key required, dry: true, confidential: true

Safety contract (fail closed):
- ``get_quotes()`` sends ONLY a minimal whitelisted JSON body
  ``{origin_asset, destination_asset, amount (atomic integer), confidential: true, dry: true}``.
  It never forwards notes, raw user text, wallet addresses or arbitrary headers.
- ``submit_intent()`` NEVER calls the API and NEVER submits a live swap. It returns
  an explicitly labelled dry-run / quote-only receipt.
- Unsupported tokens, non-atomic amounts, malformed responses, non-200 responses
  or ANY policy warning cause an ``AgentApiError`` (the Validator fails closed).
- The API key is read from ``NEAR_INTENTS_AGENT_API_KEY`` and only ever placed
  in the ``X-API-Key`` request header for authenticated endpoints. Grant tokens
  are not needed for dry quotes and are never sent.

Token asset IDs / decimals are pinned from the live public ``GET /v1/tokens``
snapshot checked on 2026-12-25/27 (266 assets) and recorded in
``docs/evidence/`` at the repository root. They can be inspected live with
``get_tokens()``. BNB Chain / BSC coverage: BNB, USDT and USDC on BSC, each a
distinct verified preflight asset (USDC on BSC is NOT the same asset as USDC on
Base — the chain comes from the validated intent, never guessed by the LLM).
Every registry entry is explicitly tagged ``verified_preflight``.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Callable, Protocol
from urllib.parse import quote as urlquote

from src import telemetry
from src.models import Intent
from src.near_intents_adapter import Quote
from src.token_catalog import (
    DEFAULT_CHAINS,
    TokenCatalogError,
    all_verified_assets,
    canonical_symbol,
    chain_label,
    route_label,
    verified_assets_for_chain,
)
from src.token_catalog import resolve_chain as _catalog_resolve_chain
from src.safe_http import (
    MAX_RESPONSE_BYTES,
    NoRedirectHandler as _NoRedirect,  # re-exported for backwards compatibility
    ResponseTooLarge,
    UrllibTransport,
    validate_http_url,
)

DEFAULT_BASE_URL = "https://api.agentsonintents.com"
MAX_JSON_DIGITS = 80
# Retry policy for read-only dry quotes / public metadata. All calls made by
# this adapter are read-only (dry quotes and GET metadata), so bounded retries
# on transient failures are safe. 4xx validation/auth errors are never retried.
RETRYABLE_STATUS_CODES = frozenset({408, 425, 429, 500, 502, 503, 504})
_ATOMIC_RE = re.compile(r"^[0-9]+$")
_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_PAIR_RE = re.compile(r"^[A-Za-z0-9]+/[A-Za-z0-9]+$")

# Built from the shared token catalog: verified against public
# GET https://api.agentsonintents.com/v1/tokens on 2026-12-25/27 and pinned in
# docs/evidence/. Primary key is the token symbol; extra verified chain
# variants (e.g. USDC on BSC) are keyed SYMBOL_CHAIN so no asset is shadowed.
TOKEN_REGISTRY: dict[str, dict] = {}
TOKEN_VARIANTS: dict[tuple[str, str], dict] = {}
for _asset in all_verified_assets():
    # The documented default chain keeps the bare symbol key (USDC = USDC on
    # Base; USDT / BNB = BSC); extra verified chains get SYMBOL_CHAIN keys.
    _key = (
        _asset.symbol
        if _asset.chain == DEFAULT_CHAINS[_asset.symbol]
        else f"{_asset.symbol}_{_asset.chain.upper()}"
    )
    _entry = {
        "asset_id": _asset.asset_id,
        "decimals": _asset.decimals,
        "blockchain": _asset.chain,
        "api_symbol": _asset.api_symbol,
        "verification": _asset.verification,
        "evidence": _asset.evidence,
    }
    TOKEN_REGISTRY[_key] = _entry
    TOKEN_VARIANTS[(_asset.symbol, _asset.chain)] = _entry

_VERIFIED_ASSET_IDS = frozenset(meta["asset_id"] for meta in TOKEN_REGISTRY.values())

# The ONLY JSON keys that may leave the process for a swap dry quote.
OUTBOUND_SWAP_FIELDS = (
    "origin_asset",
    "destination_asset",
    "amount",
    "confidential",
    "dry",
)


class AgentApiError(RuntimeError):
    """Fail-closed error raised by the read-only Agent API adapter."""


class AgentApiTransport(Protocol):
    def request(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        body: bytes | None,
        timeout: float,
    ) -> tuple[int, bytes]: ...


def _validate_base_url(raw: str) -> str:
    try:
        return validate_http_url(raw, allow_path=False, label="Agent API base URL")
    except ValueError as exc:
        raise AgentApiError(str(exc)) from exc


def _parse_atomic(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise AgentApiError(f"{field} is not an atomic integer string")
    text = str(value).strip()
    if not _ATOMIC_RE.match(text) or len(text) > MAX_JSON_DIGITS:
        raise AgentApiError(f"{field} is not a canonical atomic integer")
    return int(text)


def _to_atomic(amount: str, decimals: int) -> str:
    try:
        value = Decimal(str(amount))
    except (InvalidOperation, ValueError) as exc:
        raise AgentApiError("intent amount is not a valid decimal") from exc
    if not value.is_finite() or value <= 0:
        raise AgentApiError("intent amount must be positive")
    scaled = value.scaleb(decimals)
    if scaled != scaled.to_integral_value():
        raise AgentApiError(
            f"amount has more decimal places than the token supports ({decimals})"
        )
    atomic = int(scaled)
    if atomic <= 0:
        raise AgentApiError("amount rounds to zero atomic units")
    return str(atomic)


def _from_atomic(atomic: int, decimals: int) -> str:
    value = Decimal(atomic) / (Decimal(10) ** decimals)
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if not text or text in ("-0", "0"):
        return "0"
    return text


def _resolve_token(symbol: object, chain: object = None) -> dict:
    """Resolve a token (and optional chain) to a verified preflight asset.

    Fail closed: unknown symbols, unknown chains, and chain/token pairs without
    a pinned verified preflight asset all raise AgentApiError. Aliases such as
    WBNB resolve to their canonical token (BNB on BSC).
    """
    try:
        token = canonical_symbol(symbol)
    except TokenCatalogError as exc:
        raise AgentApiError(str(exc)) from exc
    if chain not in (None, ""):
        try:
            resolved = _catalog_resolve_chain(token, chain)
        except TokenCatalogError as exc:
            raise AgentApiError(str(exc)) from exc
    else:
        resolved = DEFAULT_CHAINS[token]
    meta = TOKEN_VARIANTS.get((token, resolved))
    if meta is None:
        raise AgentApiError(f"no verified preflight asset for {token} on {resolved}")
    return meta


class AgentApiAdapter:
    """Read-only Agent API adapter: dry quotes + public metadata, never live."""

    mode = "agent_api_dry_run"
    live_execution = False

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        agent_id: str | None = None,
        transport: AgentApiTransport | None = None,
        timeout: float = 15.0,
        max_attempts: int = 3,
        backoff_base: float = 0.5,
        backoff_cap: float = 4.0,
        tokens_ttl: float = 300.0,
        sleep: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
    ):
        self.api_key = (
            api_key
            if api_key is not None
            else os.environ.get("NEAR_INTENTS_AGENT_API_KEY", "")
        ).strip()
        raw_base = (
            base_url
            if base_url is not None
            else os.environ.get("NEAR_INTENTS_AGENT_API_URL", DEFAULT_BASE_URL)
        )
        self.base_url = _validate_base_url(raw_base or DEFAULT_BASE_URL)
        self.agent_id = (
            agent_id if agent_id is not None else os.environ.get("AGENT_ID", "")
        ).strip()
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout <= 0:
            raise AgentApiError("timeout must be a positive number of seconds")
        if isinstance(max_attempts, bool) or not isinstance(max_attempts, int) or not 1 <= max_attempts <= 5:
            raise AgentApiError("max_attempts must be an integer between 1 and 5")
        if backoff_base < 0 or backoff_cap < 0:
            raise AgentApiError("backoff values must be non-negative")
        if tokens_ttl < 0:
            raise AgentApiError("tokens_ttl must be non-negative")
        self.transport = transport or UrllibTransport()
        self.timeout = float(timeout)
        self.max_attempts = max_attempts
        self.backoff_base = float(backoff_base)
        self.backoff_cap = float(backoff_cap)
        self.tokens_ttl = float(tokens_ttl)
        self._sleep = sleep or time.sleep
        self._clock = clock or time.monotonic
        self._tokens_cache: list[dict] | None = None
        self._tokens_cached_at: float = 0.0
        self._tokens_lock = threading.Lock()

    # ── public read-only metadata ─────────────────────────────────────────────

    def get_network(self) -> dict:
        data = self._request_json("GET", "/v1/network", auth=False)
        if not isinstance(data, dict):
            raise AgentApiError("network response is not a JSON object")
        return data

    def whoami(self) -> dict:
        data = self._request_json("GET", "/v1/whoami", auth=True)
        if not isinstance(data, dict):
            raise AgentApiError("whoami response is not a JSON object")
        return data

    def get_tokens(self, *, refresh: bool = False) -> list[dict]:
        with self._tokens_lock:
            now = self._clock()
            if (
                not refresh
                and self._tokens_cache is not None
                and (now - self._tokens_cached_at) < self.tokens_ttl
            ):
                return [dict(item) for item in self._tokens_cache]
            data = self._request_json("GET", "/v1/tokens", auth=False)
            if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                raise AgentApiError("tokens response is malformed (expected {data: [...]})")
            tokens: list[dict] = []
            for item in data["data"]:
                if not isinstance(item, dict):
                    raise AgentApiError("malformed token entry")
                asset_id = item.get("asset_id")
                symbol = item.get("symbol")
                decimals = item.get("decimals")
                if not isinstance(asset_id, str) or not asset_id:
                    raise AgentApiError("token entry missing asset_id")
                if not isinstance(symbol, str) or not symbol:
                    raise AgentApiError("token entry missing symbol")
                if (
                    isinstance(decimals, bool)
                    or not isinstance(decimals, int)
                    or not 0 <= decimals <= 36
                ):
                    raise AgentApiError("token entry has invalid decimals")
                blockchain = item.get("blockchain")
                tokens.append(
                    {
                        "asset_id": asset_id,
                        "symbol": symbol,
                        "decimals": decimals,
                        "blockchain": blockchain,
                        "chain_label": chain_label(blockchain),
                        "price": item.get("price"),
                        "verification": "live_public_metadata",
                        "pinned_verified_preflight": asset_id in _VERIFIED_ASSET_IDS,
                    }
                )
            self._tokens_cache = tokens
            self._tokens_cached_at = self._clock()
            return [dict(item) for item in tokens]

    def readiness(self) -> dict:
        """Local configuration readiness (no network call, no secrets)."""
        reasons: list[str] = []
        if not self.api_key:
            reasons.append("api_key_missing")
        if not self.agent_id:
            reasons.append("agent_id_missing")
        elif not _AGENT_ID_RE.match(self.agent_id):
            reasons.append("agent_id_malformed")
        return {"ready": not reasons, "mode": self.mode, "reasons": reasons}

    def preflight(self) -> dict:
        """Sanitized status summary — never returns API key/tenant identifiers."""
        network = self.get_network()
        whoami = self.whoami()
        tokens = self.get_tokens()
        status = network.get("status")
        overall = status.get("overall") if isinstance(status, dict) else None
        return {
            "mode": self.mode,
            "execution_mode": "dry_run_only",
            "live_execution": False,
            "base_url": self.base_url,
            "network": network.get("network"),
            "network_status": overall,
            "authenticated": bool(whoami),
            "tokens": len(tokens),
            "agent_id_configured": bool(self.agent_id),
            "networks": {
                "supported": sorted(
                    {meta["blockchain"] for meta in TOKEN_REGISTRY.values()}
                ),
                "bsc": {
                    "chain": "bsc",
                    "label": chain_label("bsc"),
                    "verified_preflight_assets": [
                        asset.symbol for asset in verified_assets_for_chain("bsc")
                    ],
                },
            },
            "verified_preflight_assets": sorted(TOKEN_REGISTRY),
        }

    # ── read-only dry quote (the only swap call) ──────────────────────────────

    def verified_assets(self) -> list[dict]:
        """Pinned verified-preflight assets (read-only metadata, never a secret)."""
        return [
            {
                "key": key,
                **meta,
                "chain_label": chain_label(meta["blockchain"]),
            }
            for key, meta in TOKEN_REGISTRY.items()
        ]

    def build_swap_request(self, intent: Intent) -> dict:
        """Build the whitelisted, notes-free dry-swap body for an intent."""
        origin = _resolve_token(
            intent.from_token, getattr(intent, "from_chain", "") or None
        )
        destination = _resolve_token(
            intent.to_token, getattr(intent, "to_chain", "") or None
        )
        if origin["asset_id"] == destination["asset_id"]:
            raise AgentApiError("origin and destination assets must differ")
        atomic = _to_atomic(intent.amount, origin["decimals"])
        # Hard-coded privacy requirements: never send confidential:false/dry:false.
        body = {
            "origin_asset": origin["asset_id"],
            "destination_asset": destination["asset_id"],
            "amount": atomic,
            "confidential": True,
            "dry": True,
        }
        if tuple(body) != OUTBOUND_SWAP_FIELDS or "note" in body:
            raise AgentApiError("outbound swap body violated the boundary whitelist")
        return body

    def get_quotes(self, intent: Intent) -> list[Quote]:
        origin = _resolve_token(
            intent.from_token, getattr(intent, "from_chain", "") or None
        )
        destination = _resolve_token(
            intent.to_token, getattr(intent, "to_chain", "") or None
        )
        body = self.build_swap_request(intent)
        if not self.agent_id or not _AGENT_ID_RE.match(self.agent_id):
            raise AgentApiError("AGENT_ID is missing or malformed")
        if not self.api_key:
            raise AgentApiError("NEAR_INTENTS_AGENT_API_KEY is not configured")
        path = f"/v1/agents/{urlquote(self.agent_id, safe='')}/swap"
        data = self._request_json("POST", path, body=body, auth=True)

        if not isinstance(data, dict):
            raise AgentApiError("dry swap response is not a JSON object")
        if data.get("dry") is not True:
            raise AgentApiError("dry swap response did not confirm dry=true (refusing)")
        if data.get("type") != "swap":
            raise AgentApiError("dry swap response has an unexpected type")
        warnings = data.get("warnings")
        if not isinstance(warnings, list):
            raise AgentApiError("dry swap response has malformed warnings")
        if warnings:
            codes = sorted(
                {
                    str(item.get("code"))
                    for item in warnings
                    if isinstance(item, dict) and item.get("code")
                }
            )
            detail = ", ".join(codes) if codes else "unspecified warning"
            raise AgentApiError(f"Agent API dry quote returned policy warning(s): {detail}")
        quote_data = data.get("quote")
        if not isinstance(quote_data, dict):
            raise AgentApiError("dry swap response has no quote object")
        if not isinstance(data.get("spend"), dict):
            raise AgentApiError("dry swap response has no spend object")
        owner_approval = data.get("owner_approval")
        if not isinstance(owner_approval, bool):
            raise AgentApiError("dry swap response has malformed owner_approval")

        amount_out = _parse_atomic(quote_data.get("amount_out"), "quote.amount_out")
        min_out = _parse_atomic(quote_data.get("min_amount_out"), "quote.min_amount_out")
        if amount_out <= 0:
            raise AgentApiError("dry swap response quoted a non-positive output")
        if min_out <= 0:
            raise AgentApiError("dry swap response quoted a non-positive minimum output")
        if min_out > amount_out:
            raise AgentApiError("dry swap response min_amount_out exceeds amount_out")
        if "amount_in" in quote_data:
            echoed = _parse_atomic(quote_data.get("amount_in"), "quote.amount_in")
            if echoed != int(body["amount"]):
                raise AgentApiError("dry swap response echoed a different input amount")

        fee_bps = self._parse_fee_bps(data.get("fee"))
        slippage_bps = int(
            (
                (Decimal(amount_out - min_out) / Decimal(amount_out)) * Decimal(10_000)
            ).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        )
        output_human = _from_atomic(amount_out, destination["decimals"])
        if output_human == "0":
            raise AgentApiError("dry swap response output rounds to zero")

        quote_id = "dry_" + hashlib.sha256(
            json.dumps(
                {
                    "body": body,
                    "amount_out": amount_out,
                    "min_amount_out": min_out,
                    "fee_bps": fee_bps,
                    "slippage_bps": slippage_bps,
                    "owner_approval": owner_approval,
                },
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:16]

        # A clean confidential dry quote from the Agent API carries no solver
        # privacy score; the confidential:true route with zero warnings maps to
        # the strongest rating (5/5). Anything else already failed closed above.
        return [
            Quote(
                quote_id=quote_id,
                solver="near-intents-agent-api",
                fee_bps=fee_bps,
                slippage_bps=slippage_bps,
                output_amount=output_human,
                privacy_rating=5,
                memo="",
                eta_sec=None,
                from_chain=origin["blockchain"],
                to_chain=destination["blockchain"],
                route=route_label(
                    intent.from_token,
                    intent.to_token,
                    origin["blockchain"],
                    destination["blockchain"],
                ),
                verification="dry_run_read_only",
            )
        ]

    @staticmethod
    def _parse_fee_bps(fee: object) -> int:
        if fee is None:
            return 0
        if not isinstance(fee, dict):
            raise AgentApiError("dry swap response has malformed fee")
        percent = fee.get("percent")
        if isinstance(percent, bool) or not isinstance(percent, (str, int, float)):
            raise AgentApiError("dry swap response fee.percent is malformed")
        try:
            value = Decimal(str(percent))
        except (InvalidOperation, ValueError) as exc:
            raise AgentApiError("dry swap response fee.percent is not numeric") from exc
        if not value.is_finite() or value < 0 or value > Decimal("100"):
            raise AgentApiError("dry swap response fee.percent is out of range")
        bps = int((value * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        if bps > 1_000_000:
            raise AgentApiError("dry swap response fee is implausibly large")
        return bps

    # ── NEVER live: labelled dry-run receipt only ─────────────────────────────

    def submit_intent(self, quote_id: str, intent: Intent) -> dict:
        if not isinstance(quote_id, str) or not quote_id.strip():
            raise AgentApiError("quote_id is required")
        origin = _resolve_token(
            intent.from_token, getattr(intent, "from_chain", "") or None
        )
        destination = _resolve_token(
            intent.to_token, getattr(intent, "to_chain", "") or None
        )
        reference = hashlib.sha256(
            f"{quote_id}|{intent.from_token.upper()}|{intent.to_token.upper()}|{intent.amount}".encode(
                "utf-8"
            )
        ).hexdigest()[:16]
        return {
            "status": "DRY_RUN_ONLY",
            "intent_id": f"agent_api_dry_{reference}",
            "quote_id": quote_id,
            "chain": "agent-api-dry-run",
            "from_chain": origin["blockchain"],
            "to_chain": destination["blockchain"],
            "route": route_label(
                intent.from_token,
                intent.to_token,
                origin["blockchain"],
                destination["blockchain"],
            ),
            "verification": "dry_run_read_only",
            "dry_run": True,
            "live": False,
            "mode": self.mode,
            "note": "Dry-run quote preview only — no live swap was submitted and no funds moved.",
        }

    # ── optional read-only price reference from public /v1/tokens ─────────────

    def get_reference_price(self, token_pair: str) -> dict:
        if not isinstance(token_pair, str) or not _PAIR_RE.match(token_pair):
            raise ValueError("token_pair must look like 'USDC/BNB'")
        from_symbol, to_symbol = token_pair.split("/")
        from_meta = _resolve_token(from_symbol)
        to_meta = _resolve_token(to_symbol)
        if from_meta["asset_id"] == to_meta["asset_id"]:
            raise AgentApiError("reference pair must use two different assets")
        prices = {
            item["asset_id"]: item.get("price")
            for item in self.get_tokens()
            if item.get("price") is not None
        }
        try:
            from_price = Decimal(str(prices[from_meta["asset_id"]]))
            to_price = Decimal(str(prices[to_meta["asset_id"]]))
        except (KeyError, InvalidOperation, ValueError) as exc:
            raise AgentApiError("reference price unavailable from /v1/tokens") from exc
        if not from_price.is_finite() or not to_price.is_finite():
            raise AgentApiError("reference price is not finite")
        if from_price <= 0 or to_price <= 0:
            raise AgentApiError("reference price must be positive")
        ratio = from_price / to_price
        return {
            "pair": f"{from_symbol.upper()}/{to_symbol.upper()}",
            "price": format(ratio, "f"),
            "source": "agent_api_tokens",
        }

    # ── HTTP plumbing ─────────────────────────────────────────────────────────

    def _backoff_delay(self, attempt: int) -> float:
        """Deterministic exponential backoff after failed attempt `attempt` (1-based)."""
        return min(self.backoff_cap, self.backoff_base * (2 ** (attempt - 1)))

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        body: dict | None = None,
        auth: bool,
    ) -> object:
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if auth:
            if not self.api_key:
                raise AgentApiError("NEAR_INTENTS_AGENT_API_KEY is not configured")
            headers["X-API-Key"] = self.api_key
        payload = (
            json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            if body is not None
            else None
        )
        url = self.base_url + path

        status = 0
        raw = b""
        for attempt in range(1, self.max_attempts + 1):
            try:
                status, raw = self.transport.request(
                    method, url, headers, payload, self.timeout
                )
            except ResponseTooLarge as exc:
                raise AgentApiError("Agent API response exceeded the size limit") from exc
            except AgentApiError:
                raise
            except Exception as exc:  # noqa: BLE001 — fail closed, never leak raw detail
                if attempt < self.max_attempts:
                    self._sleep(self._backoff_delay(attempt))
                    continue
                raise AgentApiError(
                    f"Agent API network request failed ({type(exc).__name__})"
                ) from exc
            if len(raw) > MAX_RESPONSE_BYTES:
                raise AgentApiError("Agent API response exceeded the size limit")
            if status in RETRYABLE_STATUS_CODES and attempt < self.max_attempts:
                self._sleep(self._backoff_delay(attempt))
                continue
            break

        text = raw.decode("utf-8", errors="replace")
        try:
            data = json.loads(text) if text.strip() else None
        except json.JSONDecodeError as exc:
            if status != 200:
                raise AgentApiError(f"Agent API returned HTTP {status} with a non-JSON body") from exc
            raise AgentApiError("Agent API returned malformed JSON") from exc
        if status != 200:
            code, message = self._error_summary(data)
            suffix = f" [{code}]" if code else ""
            if message:
                suffix += f": {message}"
            raise AgentApiError(f"Agent API returned HTTP {status}{suffix}")
        if data is None:
            raise AgentApiError("Agent API returned an empty response")
        return data

    @staticmethod
    def _error_summary(data: object) -> tuple[str, str]:
        if not isinstance(data, dict):
            return "", ""
        error = data.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            message = error.get("message")
        else:
            code = data.get("code") or data.get("error")
            message = data.get("message") or data.get("detail")
        code_text = str(code) if isinstance(code, (str, int)) and not isinstance(code, bool) else ""
        message_text = (
            telemetry.redact_text(str(message))[:200]
            if isinstance(message, str) and message.strip()
            else ""
        )
        return code_text[:80], message_text
