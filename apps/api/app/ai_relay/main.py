"""The ``ai-relay`` FastAPI app: no data, no database; only a key and one outbound call."""

from __future__ import annotations

import hmac
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import httpx2
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.ai_relay.config import DEFAULT_BASE_URL, RelaySettings
from app.ai_relay.openai_client import UpstreamError, call_responses
from app.ai_relay.schemas import (
    RELAY_TOKEN_HEADER,
    GenerateRequest,
    GenerateResult,
    RelayErrorOut,
    RelayStatus,
)
from app.core.logging import configure_logging

logger = logging.getLogger("datacraft.ai_relay")

_ERROR_RESPONSES: dict[int | str, dict[str, object]] = {
    status: {"model": RelayErrorOut} for status in (429, 502, 503, 504)
}


def create_relay_app(
    settings: RelaySettings | None = None,
    transport: httpx2.BaseTransport | None = None,
) -> FastAPI:
    configure_logging("INFO")
    cfg = settings or RelaySettings()
    client = httpx2.Client(transport=transport, timeout=cfg.upstream_timeout_seconds)
    allowed_hosts = cfg.allowed_host_set
    relay_token = cfg.relay_token.get_secret_value().encode() if cfg.relay_token else None

    if cfg.base_url.rstrip("/") != DEFAULT_BASE_URL:
        logger.warning("ai relay upstream base_url differs from the default: %s", cfg.base_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        client.close()

    app = FastAPI(title="DataCraft AI relay", lifespan=lifespan, docs_url=None, redoc_url=None)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, __: RequestValidationError) -> JSONResponse:
        # Never echo the validation detail: it contains the submitted content.
        return JSONResponse(RelayErrorOut(code="INVALID_REQUEST").model_dump(), status_code=422)

    @app.middleware("http")
    async def host_guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        host = request.headers.get("host", "").strip().lower()
        if host not in allowed_hosts:
            return JSONResponse(RelayErrorOut(code="FORBIDDEN_HOST").model_dump(), status_code=403)
        if relay_token is not None:
            given = request.headers.get(RELAY_TOKEN_HEADER, "").encode()
            if not hmac.compare_digest(given, relay_token):
                return JSONResponse(
                    RelayErrorOut(code="FORBIDDEN_HOST").model_dump(), status_code=403
                )
        return await call_next(request)

    @app.get("/v1/status", response_model=RelayStatus)
    def status() -> RelayStatus:
        return RelayStatus(configured=cfg.openai_api_key is not None, model=cfg.model)

    @app.post("/v1/generate", response_model=GenerateResult, responses=_ERROR_RESPONSES)
    def generate(body: GenerateRequest) -> GenerateResult | JSONResponse:
        request_id = uuid.uuid4().hex
        started = time.perf_counter()
        code = "OK"
        input_tokens = output_tokens = 0
        try:
            result = call_responses(client, cfg, body)
            input_tokens, output_tokens = result.input_tokens, result.output_tokens
            return result
        except UpstreamError as exc:
            code = exc.code
            return JSONResponse(
                RelayErrorOut(code=exc.code).model_dump(), status_code=exc.status_code
            )
        except Exception:
            # For example a key with a character a header cannot carry. The
            # framework answers 500 without detail; the log line says it failed.
            code = "INTERNAL_ERROR"
            raise
        finally:
            logger.info(
                "ai relay generate",
                extra={
                    "request_id": request_id,
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                    "input_tokens": input_tokens,
                    "output_tokens": output_tokens,
                    "code": code,
                },
            )

    return app


app = create_relay_app()
