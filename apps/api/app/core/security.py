"""Local request guard: Host / Origin validation and CSRF control (fail closed).

The app has no login, so any web page the user visits could try to send
requests to ``localhost``. This middleware rejects every request that does not
look like it came from the app's own pages:

* ``Host`` must be the public web address or an internal service address.
  This blocks DNS-rebinding, where a hostile domain resolves to 127.0.0.1.
* ``X-Forwarded-Host`` (set by the Next.js proxy to the browser's original
  ``Host``) must be the public web address when present.
* ``Origin``, when present, must be the public web origin over ``http``.
* ``Sec-Fetch-Site``, when present, must be ``same-origin`` or ``none``.
* State-changing methods additionally require a valid ``Origin`` and the
  custom ``X-Requested-With`` header. A cross-site page cannot set a custom
  header without a CORS preflight, and this API never answers preflights.

No CORS headers are ever emitted.
"""

from __future__ import annotations

from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.errors import ErrorCode, error_response
from app.core.logging import get_logger

SAFE_METHODS = frozenset({"GET", "HEAD"})
CSRF_HEADER = "x-requested-with"
CSRF_HEADER_VALUE = "datacraft-web"
_ALLOWED_FETCH_SITES = frozenset({"same-origin", "none"})
_FORBIDDEN_MESSAGE = "허용되지 않은 출처의 요청입니다."

logger = get_logger("security")


def _single(headers: Headers, name: str) -> tuple[str | None, bool]:
    """Return ``(value, ok)``; ``ok`` is False when the header is repeated or a list."""
    values = headers.getlist(name)
    if not values:
        return None, True
    if len(values) > 1 or "," in values[0]:
        return None, False
    return values[0].strip().lower(), True


class LocalRequestGuardMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        allowed_hosts: list[str],
        internal_hosts: list[str],
    ) -> None:
        self.app = app
        self.public_hosts = frozenset(h.lower() for h in allowed_hosts)
        self.direct_hosts = self.public_hosts | frozenset(h.lower() for h in internal_hosts)
        self.allowed_origins = frozenset(f"http://{h}" for h in self.public_hosts)

    def violation(self, method: str, headers: Headers) -> str | None:
        """Return a short reason code when the request must be rejected."""
        host, ok = _single(headers, "host")
        if not ok or host is None or host not in self.direct_hosts:
            return "host"

        forwarded_host, ok = _single(headers, "x-forwarded-host")
        if not ok or (forwarded_host is not None and forwarded_host not in self.public_hosts):
            return "forwarded_host"

        origin, ok = _single(headers, "origin")
        if not ok or (origin is not None and origin not in self.allowed_origins):
            return "origin"

        fetch_site, ok = _single(headers, "sec-fetch-site")
        if not ok or (fetch_site is not None and fetch_site not in _ALLOWED_FETCH_SITES):
            return "fetch_site"

        if method not in SAFE_METHODS:
            if origin is None:
                return "origin_required"
            if headers.get(CSRF_HEADER) != CSRF_HEADER_VALUE:
                return "csrf_header"
        return None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        if scope["type"] != "http":
            # No WebSocket endpoints exist; refuse anything that is not HTTP.
            await send({"type": "websocket.close", "code": 1008})
            return

        reason = self.violation(scope["method"], Headers(scope=scope))
        if reason is None:
            await self.app(scope, receive, send)
            return

        # Log the rule that failed, never the untrusted header values.
        logger.warning(
            "request rejected by local guard",
            extra={"reason": reason, "method": scope["method"]},
        )
        response = error_response(
            Request(scope),
            status_code=403,
            code=ErrorCode.FORBIDDEN_ORIGIN,
            message=_FORBIDDEN_MESSAGE,
        )
        await response(scope, receive, send)
