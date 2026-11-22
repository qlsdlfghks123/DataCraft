"""Unified error model and exception handlers.

Every error response has the shape ``{"error": {code, message, request_id,
details}}``. Messages are user-facing Korean text and must never contain
internal file paths, SQL, stack traces, or raw exception text.
"""

from __future__ import annotations

import traceback
from enum import StrEnum

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from app.core.logging import get_logger
from app.core.request_context import REQUEST_ID_HEADER, get_request_id
from app.schemas.common import ErrorBody, ErrorDetail, ErrorResponse

logger = get_logger("errors")


class ErrorCode(StrEnum):
    VALIDATION_ERROR = "VALIDATION_ERROR"
    NOT_FOUND = "NOT_FOUND"
    METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED"
    FORBIDDEN_ORIGIN = "FORBIDDEN_ORIGIN"
    CONFLICT = "CONFLICT"
    DUPLICATE_DATA = "DUPLICATE_DATA"
    INTERRUPTED = "INTERRUPTED"
    CANCELLED = "CANCELLED"
    INVALID_REQUEST = "INVALID_REQUEST"
    INVALID_FILENAME = "INVALID_FILENAME"
    INVALID_FORMAT = "INVALID_FORMAT"
    EMPTY_FILE = "EMPTY_FILE"
    RESOURCE_LIMIT = "RESOURCE_LIMIT"
    QUERY_DENIED = "QUERY_DENIED"
    QUERY_FAILED = "QUERY_FAILED"
    PIPELINE_INVALID = "PIPELINE_INVALID"
    PIPELINE_CYCLE = "PIPELINE_CYCLE"
    PIPELINE_FAILED = "PIPELINE_FAILED"
    AI_UNAVAILABLE = "AI_UNAVAILABLE"
    AI_NOT_CONFIGURED = "AI_NOT_CONFIGURED"
    AI_AUTH_FAILED = "AI_AUTH_FAILED"
    AI_RATE_LIMITED = "AI_RATE_LIMITED"
    AI_TIMEOUT = "AI_TIMEOUT"
    AI_BAD_RESPONSE = "AI_BAD_RESPONSE"
    AI_CONTEXT_TOO_LARGE = "AI_CONTEXT_TOO_LARGE"
    HTTP_ERROR = "HTTP_ERROR"
    INTERNAL_ERROR = "INTERNAL_ERROR"


_HTTP_STATUS_ERRORS: dict[int, tuple[ErrorCode, str]] = {
    404: (ErrorCode.NOT_FOUND, "요청한 항목을 찾을 수 없습니다."),
    405: (ErrorCode.METHOD_NOT_ALLOWED, "허용되지 않는 요청 방식입니다."),
}
_GENERIC_HTTP_MESSAGE = "요청을 처리할 수 없습니다."
_INTERNAL_MESSAGE = "서버에서 문제가 발생했습니다. 잠시 후 다시 시도해 주세요."
_VALIDATION_MESSAGE = "입력값이 올바르지 않습니다."


class AppError(Exception):
    """Expected, user-facing failure. ``message`` must be safe to display."""

    def __init__(
        self,
        code: ErrorCode,
        message: str,
        *,
        status_code: int = 400,
        details: list[ErrorDetail] | None = None,
    ) -> None:
        super().__init__(code.value)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or []


def error_response(
    request: Request,
    *,
    status_code: int,
    code: ErrorCode,
    message: str,
    details: list[ErrorDetail] | None = None,
) -> JSONResponse:
    request_id = get_request_id(request)
    body = ErrorResponse(
        error=ErrorBody(
            code=code.value, message=message, request_id=request_id, details=details or []
        )
    )
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(mode="json"),
        headers={REQUEST_ID_HEADER: request_id},
    )


async def _handle_app_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, AppError)  # noqa: S101 - registered for AppError only
    return error_response(
        request,
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
        details=exc.details,
    )


async def _handle_validation_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)  # noqa: S101
    # Report the location and rule only; the rejected input value is never echoed.
    details = [
        ErrorDetail(
            field=".".join(str(part) for part in error.get("loc", ())) or None,
            message=str(error.get("msg", "invalid value")),
        )
        for error in exc.errors()
    ]
    return error_response(
        request,
        status_code=422,
        code=ErrorCode.VALIDATION_ERROR,
        message=_VALIDATION_MESSAGE,
        details=details,
    )


async def _handle_http_exception(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)  # noqa: S101
    code, message = _HTTP_STATUS_ERRORS.get(
        exc.status_code, (ErrorCode.HTTP_ERROR, _GENERIC_HTTP_MESSAGE)
    )
    return error_response(request, status_code=exc.status_code, code=code, message=message)


async def _handle_client_disconnect(request: Request, exc: Exception) -> JSONResponse:
    # The client went away mid-request (for example a cancelled upload). Nobody
    # reads this response; handling it keeps a stack trace out of the logs.
    logger.info("client disconnected before the request completed")
    return error_response(
        request,
        status_code=400,
        code=ErrorCode.INVALID_REQUEST,
        message="요청이 중간에 끊겼습니다. 다시 시도해 주세요.",
    )


async def _handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    # Log the exception type and code locations only. The exception message is
    # dropped because it may embed user data or filesystem paths.
    frames = traceback.extract_tb(exc.__traceback__)
    logger.error(
        "unhandled exception",
        extra={
            "exception_type": type(exc).__name__,
            "frames": [f"{frame.name}:{frame.lineno}" for frame in frames[-8:]],
        },
    )
    return error_response(
        request, status_code=500, code=ErrorCode.INTERNAL_ERROR, message=_INTERNAL_MESSAGE
    )


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _handle_app_error)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(ClientDisconnect, _handle_client_disconnect)
    app.add_exception_handler(Exception, _handle_unexpected_error)
