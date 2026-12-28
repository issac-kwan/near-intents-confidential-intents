"""Shared hardened stdlib HTTP plumbing.

Used by both the read-only Agent API adapter and the optional OpenAI-compatible
LLM client so every outbound call gets the same protections:

- HTTPS-only URLs (plain HTTP only for loopback hosts)
- plain-origin validation for the Agent API (no credentials/query/fragment)
- redirects are never followed (so auth headers cannot be forwarded)
- response bodies are capped at MAX_RESPONSE_BYTES
"""
from __future__ import annotations

import urllib.error
import urllib.request
from urllib.parse import urlsplit

MAX_RESPONSE_BYTES = 2 * 1024 * 1024

_LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "::1")


class SafeHttpError(RuntimeError):
    """Transport failure that is safe to surface without leaking secrets."""


class ResponseTooLarge(SafeHttpError):
    """Raised when a response exceeds the configured size limit."""


def validate_http_url(raw: str, *, allow_path: bool = False, label: str = "URL") -> str:
    """Validate and normalize an HTTP(S) base URL. Raises ValueError."""
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"{label} is empty")
    value = raw.strip().rstrip("/")
    if any(ch.isspace() for ch in value):
        raise ValueError(f"{label} must not contain whitespace")
    parsed = urlsplit(value)
    if parsed.scheme not in ("https", "http"):
        raise ValueError(f"{label} must use https (http only for localhost)")
    if parsed.scheme == "http" and parsed.hostname not in _LOOPBACK_HOSTS:
        raise ValueError(f"{label} must use https (http only for localhost)")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError(f"{label} must be a plain origin (no query/credentials/fragment)")
    if not allow_path and parsed.path not in ("", "/"):
        raise ValueError(f"{label} must be a plain origin (no path/query/credentials)")
    if not parsed.hostname:
        raise ValueError(f"{label} has no host")
    try:
        _ = parsed.port  # raises ValueError for an invalid/non-numeric port
    except ValueError as exc:
        raise ValueError(f"{label} has an invalid port") from exc
    return value


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse redirects so auth headers (X-API-Key / Bearer) are never forwarded."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        raise urllib.error.HTTPError(
            req.full_url, code, "redirects are not followed", headers, fp
        )


class UrllibTransport:
    """Minimal stdlib HTTP transport with a response-size cap and no redirects."""

    def __init__(self, max_response_bytes: int = MAX_RESPONSE_BYTES):
        self.max_response_bytes = max_response_bytes
        self._opener = urllib.request.build_opener(NoRedirectHandler())

    def request(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        body: bytes | None,
        timeout: float,
    ) -> tuple[int, bytes]:
        request = urllib.request.Request(
            url,
            data=body,
            headers=headers,
            method=method,
        )
        try:
            with self._opener.open(request, timeout=timeout) as response:
                raw = response.read(self.max_response_bytes + 1)
                status = getattr(response, "status", 200)
        except urllib.error.HTTPError as exc:
            raw = exc.read(self.max_response_bytes + 1)
            status = exc.code
        if len(raw) > self.max_response_bytes:
            raise ResponseTooLarge("HTTP response exceeded the size limit")
        return status, raw


# Backwards-compatible private alias used by older imports/tests.
_NoRedirect = NoRedirectHandler
