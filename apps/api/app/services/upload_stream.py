"""Streaming multipart receiver with an enforced size limit.

The request body is parsed incrementally and the single file part is written
straight to a staging file while its size and SHA-256 are computed. The limit
is applied to the bytes actually received (never to ``Content-Length`` alone)
and the transfer is aborted as soon as it is exceeded. Nothing is spooled to
the system temp directory.
"""

from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import BinaryIO

from python_multipart.exceptions import FormParserError
from python_multipart.multipart import MultipartParser, parse_options_header

from app.core.errors import AppError, ErrorCode
from app.db.models import FileFormat
from app.services.file_validation import validate_declared_content_type, validate_filename

FILE_FIELD = "file"
# Multipart framing (boundaries and part headers) on top of the file itself.
MULTIPART_OVERHEAD_BYTES = 64 * 1024
_MAX_BOUNDARY_LENGTH = 70
# Optional import settings that may accompany the file.
TEXT_FIELDS = frozenset({"name", "dataset_id", "encoding", "duplicate", "sheet"})
MAX_TEXT_FIELD_BYTES = 1024


@dataclass(frozen=True)
class ReceivedUpload:
    staging_path: Path
    display_name: str
    file_format: FileFormat
    size_bytes: int
    sha256: str
    fields: dict[str, str] = field(default_factory=dict)


def _bad_request(message: str = "업로드 요청 형식이 올바르지 않습니다.") -> AppError:
    return AppError(ErrorCode.INVALID_REQUEST, message, status_code=400)


def _too_large(limit_bytes: int) -> AppError:
    limit_mib = limit_bytes / (1024 * 1024)
    return AppError(
        ErrorCode.RESOURCE_LIMIT,
        f"파일이 너무 큽니다. 이 형식은 최대 {limit_mib:g} MiB까지 불러올 수 있습니다.",
        status_code=413,
    )


def parse_boundary(content_type_header: str | None) -> bytes:
    media_type, options = parse_options_header(content_type_header)
    boundary = options.get(b"boundary", b"")
    if media_type != b"multipart/form-data" or not 0 < len(boundary) <= _MAX_BOUNDARY_LENGTH:
        raise AppError(
            ErrorCode.INVALID_REQUEST,
            "파일은 multipart/form-data 형식으로 보내야 합니다.",
            status_code=415,
        )
    return boundary


class _Receiver:
    """Parser callbacks for a form with exactly one ``file`` part.

    Besides the file, only the short text fields in ``TEXT_FIELDS`` are accepted.
    """

    def __init__(self, staging_path: Path, limit_for: Callable[[FileFormat], int]) -> None:
        self.staging_path = staging_path
        self.limit_for = limit_for
        self.finished = False
        self.file_parts = 0
        self.display_name = ""
        self.file_format: FileFormat | None = None
        self.size_bytes = 0
        self.limit_bytes = 0
        self.digest = hashlib.sha256()
        self.fields: dict[str, str] = {}
        self._text_field: str | None = None
        self._text_value = bytearray()
        self._handle: BinaryIO | None = None
        self._header_name = bytearray()
        self._header_value = bytearray()
        self._headers: dict[bytes, bytes] = {}

    # --- part headers -------------------------------------------------------
    def on_part_begin(self) -> None:
        self._headers = {}

    def on_header_begin(self) -> None:
        self._header_name.clear()
        self._header_value.clear()

    def on_header_field(self, data: bytes, start: int, end: int) -> None:
        self._header_name += data[start:end]

    def on_header_value(self, data: bytes, start: int, end: int) -> None:
        self._header_value += data[start:end]

    def on_header_end(self) -> None:
        self._headers[bytes(self._header_name).lower()] = bytes(self._header_value)

    def on_headers_finished(self) -> None:
        raw_disposition = self._headers.get(b"content-disposition", b"")
        # Browsers send a bare file name. A backslash means a Windows path or an
        # escape sequence; refuse it here, before the header parser can trim it.
        if b"\\" in raw_disposition:
            raise AppError(
                ErrorCode.INVALID_FILENAME,
                "파일 이름이 올바르지 않습니다. 경로 없이 파일 이름만 사용해 주세요.",
                status_code=400,
            )
        disposition, options = parse_options_header(raw_disposition)
        field_name = options.get(b"name", b"").decode("utf-8", errors="replace")
        raw_filename = options.get(b"filename")
        if disposition != b"form-data":
            raise _bad_request()
        if raw_filename is None and field_name in TEXT_FIELDS:
            if field_name in self.fields:
                raise _bad_request("같은 항목을 두 번 보낼 수 없습니다.")
            self._text_field = field_name
            self._text_value.clear()
            return
        if field_name != FILE_FIELD or raw_filename is None:
            raise _bad_request("허용되지 않은 항목이 포함되어 있습니다.")
        self.file_parts += 1
        if self.file_parts > 1:
            raise _bad_request("한 번에 파일 하나만 불러올 수 있습니다.")

        try:
            filename = raw_filename.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise _bad_request("파일 이름을 읽을 수 없습니다.") from exc
        self.display_name, self.file_format = validate_filename(filename)
        declared_type = self._headers.get(b"content-type", b"").decode("latin-1")
        validate_declared_content_type(self.file_format, declared_type)

        self.limit_bytes = self.limit_for(self.file_format)
        self._handle = self.staging_path.open("xb")

    # --- part body ----------------------------------------------------------
    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self._text_field is not None:
            self._text_value += data[start:end]
            if len(self._text_value) > MAX_TEXT_FIELD_BYTES:
                raise _bad_request("입력값이 너무 깁니다.")
            return
        if self._handle is None:  # pragma: no cover - headers always precede data
            raise _bad_request()
        self.size_bytes += end - start
        if self.size_bytes > self.limit_bytes:
            raise _too_large(self.limit_bytes)
        chunk = memoryview(data)[start:end]
        self.digest.update(chunk)
        self._handle.write(chunk)

    def on_part_end(self) -> None:
        if self._text_field is not None:
            try:
                self.fields[self._text_field] = bytes(self._text_value).decode("utf-8")
            except UnicodeDecodeError as exc:
                raise _bad_request("입력값을 읽을 수 없습니다.") from exc
            self._text_field = None
            return
        self.close()

    def on_end(self) -> None:
        self.finished = True

    def close(self) -> None:
        if self._handle is not None:
            self._handle.close()
            self._handle = None


async def receive_upload(
    *,
    content_type: str | None,
    content_length: str | None,
    body: AsyncIterator[bytes],
    staging_path: Path,
    limit_for: Callable[[FileFormat], int],
    max_any_format_bytes: int,
) -> ReceivedUpload:
    """Stream one uploaded file to ``staging_path``.

    The staging file is removed if anything fails; on success the caller owns it.
    """
    boundary = parse_boundary(content_type)

    # A declared length beyond what any format allows is refused before reading.
    if content_length is not None:
        if not content_length.isascii() or not content_length.isdigit():
            raise _bad_request()
        if int(content_length) > max_any_format_bytes + MULTIPART_OVERHEAD_BYTES:
            raise _too_large(max_any_format_bytes)

    receiver = _Receiver(staging_path, limit_for)
    parser = MultipartParser(
        boundary,
        {
            "on_part_begin": receiver.on_part_begin,
            "on_header_begin": receiver.on_header_begin,
            "on_header_field": receiver.on_header_field,
            "on_header_value": receiver.on_header_value,
            "on_header_end": receiver.on_header_end,
            "on_headers_finished": receiver.on_headers_finished,
            "on_part_data": receiver.on_part_data,
            "on_part_end": receiver.on_part_end,
            "on_end": receiver.on_end,
        },
    )

    received_bytes = 0
    try:
        async for chunk in body:
            received_bytes += len(chunk)
            if received_bytes > max_any_format_bytes + MULTIPART_OVERHEAD_BYTES:
                raise _too_large(max_any_format_bytes)
            try:
                parser.write(chunk)
            except FormParserError as exc:
                raise _bad_request() from exc
        try:
            parser.finalize()
        except FormParserError as exc:
            raise _bad_request() from exc

        if not receiver.finished or receiver.file_parts != 1 or receiver.file_format is None:
            raise _bad_request("불러올 파일을 선택해 주세요.")
        if receiver.size_bytes == 0:
            raise AppError(ErrorCode.EMPTY_FILE, "빈 파일은 불러올 수 없습니다.", status_code=400)
    except BaseException:
        receiver.close()
        staging_path.unlink(missing_ok=True)
        raise
    receiver.close()

    return ReceivedUpload(
        staging_path=staging_path,
        display_name=receiver.display_name,
        file_format=receiver.file_format,
        size_bytes=receiver.size_bytes,
        sha256=receiver.digest.hexdigest(),
        fields=dict(receiver.fields),
    )
