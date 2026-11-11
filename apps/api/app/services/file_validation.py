"""Upload validation: file name, declared type and actual content.

All checks fail closed. Nothing here executes or interprets file content
beyond reading signatures and the ZIP directory of XLSX containers.
"""

from __future__ import annotations

import unicodedata
import zipfile
from pathlib import Path

from app.core.errors import AppError, ErrorCode
from app.db.models import FileFormat

MAX_DISPLAY_NAME_LENGTH = 255
SNIFF_BYTES = 64 * 1024

EXTENSION_FORMATS: dict[str, FileFormat] = {
    "csv": FileFormat.CSV,
    "xlsx": FileFormat.XLSX,
    "json": FileFormat.JSON,
    "jsonl": FileFormat.JSONL,
    "ndjson": FileFormat.JSONL,
    "parquet": FileFormat.PARQUET,
}

_GENERIC_TYPES = frozenset({"", "application/octet-stream"})
# Content types browsers and common tools send for each format. Anything else
# (for example image/png for a .csv) is an invalid combination.
ALLOWED_CONTENT_TYPES: dict[FileFormat, frozenset[str]] = {
    FileFormat.CSV: _GENERIC_TYPES
    | {"text/csv", "text/plain", "application/csv", "application/vnd.ms-excel"},
    FileFormat.XLSX: _GENERIC_TYPES
    | {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
    FileFormat.JSON: _GENERIC_TYPES | {"application/json", "text/json", "text/plain"},
    FileFormat.JSONL: _GENERIC_TYPES
    | {
        "application/jsonl",
        "application/x-ndjson",
        "application/x-jsonlines",
        "application/json",
        "text/plain",
    },
    FileFormat.PARQUET: _GENERIC_TYPES
    | {"application/vnd.apache.parquet", "application/x-parquet", "application/parquet"},
}

# Signatures of binary containers and executables that are never valid text data.
_BINARY_SIGNATURES: tuple[bytes, ...] = (
    b"PK\x03\x04",  # zip / office
    b"PK\x05\x06",
    b"PAR1",  # parquet
    b"MZ",  # windows executable
    b"\x7fELF",
    b"%PDF",
    b"\x1f\x8b",  # gzip
    b"BZh",
    b"\xfd7zXZ\x00",
    b"7z\xbc\xaf\x27\x1c",
    b"Rar!",
    b"\xd0\xcf\x11\xe0",  # legacy office (xls/doc)
    b"\x89PNG",
    b"\xff\xd8\xff",
    b"GIF8",
    b"SQLite format 3",
)
_UTF8_BOM = b"\xef\xbb\xbf"
_XLSX_REQUIRED_ENTRIES = ("[Content_Types].xml", "xl/workbook.xml")
_PARQUET_MAGIC = b"PAR1"

_WINDOWS_RESERVED_CHARS = frozenset('<>:"|?*')


def _invalid_filename() -> AppError:
    return AppError(
        ErrorCode.INVALID_FILENAME,
        "파일 이름이 올바르지 않습니다. 경로 없이 파일 이름만 사용해 주세요.",
        status_code=400,
    )


def _unsupported_format() -> AppError:
    return AppError(
        ErrorCode.INVALID_FORMAT,
        "지원하지 않는 파일 형식입니다. CSV, XLSX, JSON, JSONL, Parquet 파일만 불러올 수 있습니다.",
        status_code=415,
    )


def _content_mismatch(file_format: FileFormat) -> AppError:
    return AppError(
        ErrorCode.INVALID_FORMAT,
        f"파일 내용이 {file_format.value.upper()} 형식과 일치하지 않습니다.",
        status_code=400,
    )


def validate_filename(raw_name: str) -> tuple[str, FileFormat]:
    """Validate a client-supplied file name and return ``(display_name, format)``.

    The name is used for display only and never to build a storage path.
    Names that carry any path information are rejected outright rather than
    silently trimmed.
    """
    name = unicodedata.normalize("NFC", raw_name)
    if not name or len(name) > MAX_DISPLAY_NAME_LENGTH or name != name.strip():
        raise _invalid_filename()
    if any(ch in name for ch in ("/", "\\")) or any(ch in _WINDOWS_RESERVED_CHARS for ch in name):
        raise _invalid_filename()
    if any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name):
        raise _invalid_filename()
    if name in {".", ".."} or name.startswith(".") or name.endswith("."):
        raise _invalid_filename()

    stem, dot, extension = name.rpartition(".")
    if not dot or not stem:
        raise _unsupported_format()
    file_format = EXTENSION_FORMATS.get(extension.lower())
    if file_format is None:
        raise _unsupported_format()
    return name, file_format


def validate_declared_content_type(file_format: FileFormat, content_type: str) -> None:
    """Reject extension / MIME combinations that cannot be legitimate."""
    media_type = content_type.split(";", 1)[0].strip().lower()
    if media_type not in ALLOWED_CONTENT_TYPES[file_format]:
        raise AppError(
            ErrorCode.INVALID_FORMAT,
            "파일 확장자와 파일 종류가 일치하지 않습니다.",
            status_code=415,
        )


def _read_head(path: Path) -> bytes:
    with path.open("rb") as handle:
        return handle.read(SNIFF_BYTES)


def _check_text(path: Path, file_format: FileFormat) -> None:
    head = _read_head(path)
    if any(head.startswith(signature) for signature in _BINARY_SIGNATURES):
        raise _content_mismatch(file_format)
    if b"\x00" in head:
        # Also covers UTF-16/UTF-32 text, which is not supported.
        raise AppError(
            ErrorCode.INVALID_FORMAT,
            "텍스트 파일이 아니거나 지원하지 않는 문자 인코딩입니다. "
            "UTF-8로 저장한 뒤 다시 시도해 주세요.",
            status_code=400,
        )
    if file_format in {FileFormat.JSON, FileFormat.JSONL}:
        body = head.removeprefix(_UTF8_BOM).lstrip()
        expected = b"[" if file_format is FileFormat.JSON else b"{"
        if not body.startswith(expected):
            raise AppError(
                ErrorCode.INVALID_FORMAT,
                "JSON 파일은 객체 배열([ ... ])이어야 하고, "
                "JSONL 파일은 한 줄에 객체 하나({ ... })여야 합니다.",
                status_code=400,
            )


def _check_parquet(path: Path) -> None:
    size = path.stat().st_size
    if size < 12:
        raise _content_mismatch(FileFormat.PARQUET)
    with path.open("rb") as handle:
        head = handle.read(4)
        handle.seek(-4, 2)
        tail = handle.read(4)
    if head != _PARQUET_MAGIC or tail != _PARQUET_MAGIC:
        raise _content_mismatch(FileFormat.PARQUET)


def _check_xlsx(path: Path, *, max_uncompressed_bytes: int, max_entries: int) -> None:
    if not _read_head(path).startswith(b"PK\x03\x04"):
        raise _content_mismatch(FileFormat.XLSX)
    try:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
    except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, ValueError) as exc:
        raise _content_mismatch(FileFormat.XLSX) from exc

    if len(entries) > max_entries:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "엑셀 파일의 내부 구성 요소가 너무 많아 불러올 수 없습니다.",
            status_code=413,
        )
    # The declared sizes are read from the ZIP directory without extracting.
    if sum(entry.file_size for entry in entries) > max_uncompressed_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "엑셀 파일의 압축을 풀었을 때 크기가 허용 한도를 넘습니다.",
            status_code=413,
        )
    if any(entry.flag_bits & 0x1 for entry in entries):
        raise AppError(
            ErrorCode.INVALID_FORMAT,
            "암호로 보호된 엑셀 파일은 불러올 수 없습니다.",
            status_code=400,
        )

    names = {entry.filename for entry in entries}
    lowered = {name.lower() for name in names}
    if any(name.endswith("vbaproject.bin") for name in lowered):
        raise AppError(
            ErrorCode.INVALID_FORMAT,
            "매크로가 포함된 엑셀 파일은 불러올 수 없습니다. 매크로 없이 .xlsx로 저장해 주세요.",
            status_code=400,
        )
    if any(required not in names for required in _XLSX_REQUIRED_ENTRIES):
        raise _content_mismatch(FileFormat.XLSX)


def validate_content(
    path: Path,
    file_format: FileFormat,
    *,
    max_xlsx_uncompressed_bytes: int,
    max_xlsx_entries: int,
) -> None:
    """Check that the stored bytes look like the format the extension claims."""
    if file_format is FileFormat.PARQUET:
        _check_parquet(path)
    elif file_format is FileFormat.XLSX:
        _check_xlsx(
            path,
            max_uncompressed_bytes=max_xlsx_uncompressed_bytes,
            max_entries=max_xlsx_entries,
        )
    else:
        _check_text(path, file_format)
