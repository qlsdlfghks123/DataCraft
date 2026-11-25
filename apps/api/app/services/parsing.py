"""Deterministic file parsing and schema normalization (Polars).

Every supported format is reduced to the same internal schema:

* Column names are normalized by fixed rules (see ``normalize_column_names``);
  the original names are kept alongside.
* Column types are one of ``integer`` (Int64), ``float`` (Float64),
  ``decimal`` (exact fixed point, Decimal(38, scale)), ``boolean``,
  ``string``, ``date``, ``datetime`` (microseconds, no time zone) and
  ``time``. Nested or binary columns are rejected, never flattened.
* Typed formats (XLSX, Parquet, JSON numbers/booleans) keep their types.
  Text values are typed by explicit rules (see ``infer_text_column``):
  CSV columns by all rules, JSON/JSONL string columns by the date rules only.
* A number is never changed silently (ADR-017): text numbers that a 64-bit
  float cannot hold exactly become ``decimal``; when that is not possible
  either, the column becomes ``float`` with a warning.

These are fixed rules, not statistical guesses: the same bytes and options
always produce the same table. No file content is executed or evaluated.
"""

from __future__ import annotations

import datetime
import io
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import fastexcel
import polars as pl

from app.core.errors import AppError, ErrorCode
from app.db.models import FileFormat
from app.domain.text_types import (
    BOOLEAN_PATTERN,
    DATE_PATTERN,
    DATETIME_PATTERN,
    FLOAT_PATTERN,
    INTEGER_PATTERN,
    LEADING_ZERO_PATTERN,
)

CsvEncoding = Literal["utf-8", "cp949"]
#: Called between steps of a parse; raises to stop it (the import ran out of time).
Checkpoint = Callable[[], None]
LogicalType = Literal[
    "integer", "float", "decimal", "boolean", "string", "date", "datetime", "time"
]

#: Digits of every ``decimal`` column; its scale (digits after the point) varies.
DECIMAL_PRECISION = 38
#: Any decimal number with at most this many significant digits survives a
#: round trip through a 64-bit float unchanged (IEEE 754 binary64, DBL_DIG).
FLOAT_EXACT_DIGITS = 15
#: Smallest positive normal 64-bit float; below it digits are lost.
_SMALLEST_NORMAL_FLOAT = 2.2250738585072014e-308

SUPPORTED_ENCODINGS: tuple[CsvEncoding, ...] = ("utf-8", "cp949")
MAX_COLUMN_NAME_LENGTH = 128
RESERVED_PREFIX = "__"  # reserved for internal columns such as __row_index
CSV_DELIMITERS = (",", ";", "\t", "|")
_UTF8_BOM = b"\xef\xbb\xbf"

# --- text typing rules (anchored, applied to every non-null value) ----------
# Shared with the quality report, which counts the values that match them.
_INTEGER_RE = INTEGER_PATTERN
_FLOAT_RE = FLOAT_PATTERN
_LEADING_ZERO_RE = LEADING_ZERO_PATTERN
_BOOLEAN_RE = BOOLEAN_PATTERN
_DATE_RE = DATE_PATTERN
_DATETIME_RE = DATETIME_PATTERN
_DATETIME_WITHOUT_SECONDS_RE = r"^([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2})$"

_INTEGER_DTYPES = (pl.Int8, pl.Int16, pl.Int32, pl.Int64, pl.UInt8, pl.UInt16, pl.UInt32)
_WIDE_INTEGER_DTYPES = (pl.UInt64, pl.Int128, pl.UInt128)


@dataclass(frozen=True)
class ParseWarning:
    code: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {"code": self.code, "message": self.message}


@dataclass(frozen=True)
class ColumnInfo:
    name: str
    original_name: str
    position: int
    type: LogicalType
    null_count: int

    def as_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "original_name": self.original_name,
            "position": self.position,
            "type": self.type,
            "null_count": self.null_count,
        }


@dataclass(frozen=True)
class ParseLimits:
    max_rows: int
    max_columns: int


@dataclass(frozen=True)
class ParsedTable:
    frame: pl.DataFrame
    columns: list[ColumnInfo]
    source: dict[str, Any]
    warnings: list[ParseWarning] = field(default_factory=list)

    @property
    def row_count(self) -> int:
        return self.frame.height

    def schema_document(self) -> dict[str, Any]:
        """JSON document stored with the dataset version."""
        return {
            "columns": [column.as_dict() for column in self.columns],
            "source": self.source,
            "warnings": [warning.as_dict() for warning in self.warnings],
        }


# --- errors -----------------------------------------------------------------


def _invalid(message: str) -> AppError:
    return AppError(ErrorCode.INVALID_FORMAT, message, status_code=400)


def _empty(message: str = "데이터 행이 없는 파일은 불러올 수 없습니다.") -> AppError:
    return AppError(ErrorCode.EMPTY_FILE, message, status_code=400)


def _limit(message: str) -> AppError:
    return AppError(ErrorCode.RESOURCE_LIMIT, message, status_code=413)


def _check_shape(rows: int, columns: int, limits: ParseLimits) -> None:
    if columns == 0:
        raise _empty("열이 없는 파일은 불러올 수 없습니다.")
    if columns > limits.max_columns:
        raise _limit(
            f"열이 너무 많습니다. 최대 {limits.max_columns:,}개 열까지 불러올 수 있습니다."
        )
    if rows == 0:
        raise _empty()
    if rows > limits.max_rows:
        raise _limit(f"행이 너무 많습니다. 최대 {limits.max_rows:,}개 행까지 불러올 수 있습니다.")


# --- column names -----------------------------------------------------------


def _clean_name(raw: object, position: int) -> str:
    text = unicodedata.normalize("NFC", "" if raw is None else str(raw))
    # Keep letters, digits and underscore (any script); everything else separates words.
    text = re.sub(r"[^\w]+", "_", text, flags=re.UNICODE).strip("_")
    if not text:
        return f"column_{position}"
    if text[0].isdigit():
        text = f"col_{text}"
    return text[:MAX_COLUMN_NAME_LENGTH].rstrip("_") or f"column_{position}"


def normalize_column_names(original: list[object]) -> list[str]:
    """Return SQL-friendly, unique column names for the given header values.

    Rules, applied in order:
    1. Unicode NFC; any run of characters other than letters, digits and ``_``
       becomes a single ``_``; leading and trailing ``_`` are removed.
       (This also removes the reserved internal ``__`` prefix.)
    2. An empty result becomes ``column_<position>`` (1-based).
    3. A name starting with a digit gets the prefix ``col_``.
    4. Names are cut to 128 characters.
    5. Names that collide ignoring case get ``_2``, ``_3``, ... in column order.
    """
    names: list[str] = []
    used: set[str] = set()
    for position, raw in enumerate(original, start=1):
        base = _clean_name(raw, position)
        candidate = base
        suffix = 2
        while candidate.casefold() in used:
            tail = f"_{suffix}"
            candidate = f"{base[: MAX_COLUMN_NAME_LENGTH - len(tail)]}{tail}"
            suffix += 1
        used.add(candidate.casefold())
        names.append(candidate)
    return names


# --- text typing ------------------------------------------------------------


def _parses_without_loss(original: pl.Series, converted: pl.Series) -> bool:
    return converted.null_count() == original.null_count()


def _to_datetime(values: pl.Series) -> pl.Series:
    normalized = values.str.replace("T", " ", literal=True).str.replace(
        _DATETIME_WITHOUT_SECONDS_RE, "${1}:00"
    )
    return normalized.str.to_datetime("%Y-%m-%d %H:%M:%S%.f", strict=False, time_unit="us")


def significant_digits(numbers: pl.Series) -> pl.Series:
    """Significant digits of each number text ("0.0120" and "1.2e5" have 2)."""
    digits = numbers.str.replace(r"[eE].*$", "").str.replace_all(r"[^0-9]", "")
    return digits.str.strip_chars_start("0").str.strip_chars_end("0").str.len_chars()


def _longest(texts: pl.Series) -> int:
    """Characters in the longest text (0 for none)."""
    longest = texts.str.len_chars().max()
    return longest if isinstance(longest, int) else 0


def _as_decimal(values: pl.Series, present: pl.Series) -> pl.Series | None:
    """``values`` as Decimal(38, scale) with every digit kept, or None if that is impossible.

    The scale is the largest number of digits after the point, so no value is
    rounded. Numbers in exponent notation are not fixed-point text and are
    refused, as are numbers with more than 38 digits in total.
    """
    if bool(present.str.contains(r"[eE]").any()):
        return None
    scale = _longest(present.str.extract(r"\.([0-9]*)$", 1).fill_null(""))
    whole = present.str.replace(r"^[+-]", "").str.replace(r"\..*$", "").str.strip_chars_start("0")
    if scale + _longest(whole) > DECIMAL_PRECISION:
        return None
    converted = values.cast(pl.Decimal(DECIMAL_PRECISION, scale), strict=False)
    return converted if _parses_without_loss(values, converted) else None


def _infer_number(
    values: pl.Series, present: pl.Series, warnings: list[ParseWarning], label: str
) -> pl.Series:
    """Type number text that is not all integers: float, or decimal when float would lose digits."""
    as_float = values.cast(pl.Float64, strict=False)
    if not _parses_without_loss(values, as_float) or bool(as_float.is_infinite().any()):
        # Out of the float range: kept as text, exactly as written.
        return values
    digits = significant_digits(present)
    magnitude = as_float.drop_nulls().abs()
    lossy = (digits > FLOAT_EXACT_DIGITS) | ((magnitude < _SMALLEST_NORMAL_FLOAT) & (digits > 0))
    if not bool(lossy.any()):
        return as_float
    exact = _as_decimal(values, present)
    if exact is not None:
        warnings.append(
            ParseWarning(
                "DECIMAL_KEPT",
                f"'{label}' 열에 실수로는 정확히 담을 수 없는 숫자"
                f"(유효숫자 {FLOAT_EXACT_DIGITS}자리 초과)가 있어 정밀 소수로 저장했습니다.",
            )
        )
        return exact
    warnings.append(
        ParseWarning(
            "FLOAT_PRECISION_REDUCED",
            f"'{label}' 열에 유효숫자가 {FLOAT_EXACT_DIGITS}자리를 넘는 숫자가 있지만 "
            f"정밀 소수(최대 {DECIMAL_PRECISION}자리, 지수 표기 제외)로도 담을 수 없어 "
            "실수로 저장했습니다. 끝자리가 원본과 다를 수 있습니다.",
        )
    )
    return as_float


def infer_text_column(
    values: pl.Series,
    *,
    temporal_only: bool = False,
    warnings: list[ParseWarning] | None = None,
    label: str | None = None,
) -> pl.Series:
    """Type a string column by fixed rules; return it unchanged if none applies.

    A rule applies only when *every* non-null value matches it and converts
    without loss. Order: integer, number, boolean, date, datetime.
    Integers and numbers with a leading zero ("007") and integers outside the
    64-bit range stay text. Numbers become ``float`` when every value has at
    most 15 significant digits (a float holds them exactly), else ``decimal``
    when they fit Decimal(38, scale), else ``float`` with a warning (ADR-017).
    ``temporal_only`` restricts typing to the date and datetime rules.
    Warnings are appended to ``warnings`` and name the column as ``label``.
    """
    present = values.drop_nulls()
    if present.len() == 0:
        return values

    def all_match(pattern: str) -> bool:
        return bool(present.str.contains(pattern).all())

    if not temporal_only:
        numeric_like = all_match(_FLOAT_RE)
        if numeric_like and not bool(present.str.contains(_LEADING_ZERO_RE).any()):
            if all_match(_INTEGER_RE):
                as_int = values.cast(pl.Int64, strict=False)
                # An integer too large for Int64 is an identifier, not a quantity.
                return as_int if _parses_without_loss(values, as_int) else values
            return _infer_number(
                values, present, [] if warnings is None else warnings, label or values.name
            )
        if not numeric_like and all_match(_BOOLEAN_RE):
            return values.str.to_lowercase() == "true"

    if all_match(_DATE_RE):
        as_date = values.str.to_date("%Y-%m-%d", strict=False)
        return as_date if _parses_without_loss(values, as_date) else values
    if all_match(_DATETIME_RE):
        as_datetime = _to_datetime(values)
        return as_datetime if _parses_without_loss(values, as_datetime) else values
    return values


# --- canonical types --------------------------------------------------------


def _canonicalize(
    series: pl.Series, original_name: str, warnings: list[ParseWarning]
) -> tuple[pl.Series, LogicalType]:
    dtype = series.dtype
    if dtype == pl.Null:
        return series.cast(pl.String), "string"
    if dtype in _INTEGER_DTYPES:
        return series.cast(pl.Int64), "integer"
    if dtype in _WIDE_INTEGER_DTYPES:
        narrowed = series.cast(pl.Int64, strict=False)
        if _parses_without_loss(series, narrowed):
            return narrowed, "integer"
        warnings.append(
            ParseWarning(
                "INTEGER_OUT_OF_RANGE",
                f"'{original_name}' 열에 64비트 범위를 넘는 정수가 있어 문자열로 저장했습니다.",
            )
        )
        return series.cast(pl.String), "string"
    if dtype in (pl.Float32, pl.Float64):
        return series.cast(pl.Float64), "float"
    if isinstance(dtype, pl.Decimal):
        # Every digit is kept; only the precision is widened to the common 38.
        scale = dtype.scale or 0
        return series.cast(pl.Decimal(DECIMAL_PRECISION, scale)), "decimal"
    if dtype == pl.Boolean:
        return series, "boolean"
    if dtype == pl.String:
        return series, "string"
    if isinstance(dtype, pl.Categorical | pl.Enum):
        return series.cast(pl.String), "string"
    if dtype == pl.Date:
        return series, "date"
    if isinstance(dtype, pl.Datetime):
        if dtype.time_zone is not None:
            warnings.append(
                ParseWarning(
                    "TIMEZONE_CONVERTED",
                    f"'{original_name}' 열의 시각을 UTC 기준으로 변환해 저장했습니다.",
                )
            )
            series = series.dt.convert_time_zone("UTC").dt.replace_time_zone(None)
        return series.cast(pl.Datetime("us")), "datetime"
    if dtype == pl.Time:
        return series, "time"
    raise _invalid(
        f"'{original_name}' 열은 지원하지 않는 자료형입니다. "
        "목록·객체 같은 중첩 구조나 바이너리 값은 불러올 수 없습니다."
    )


def _finalize(
    frame: pl.DataFrame,
    original_names: list[object],
    *,
    source: dict[str, Any],
    warnings: list[ParseWarning],
    limits: ParseLimits,
    text_inference: Literal["all", "temporal", "none"],
    checkpoint: Checkpoint | None = None,
) -> ParsedTable:
    # Reading the file itself cannot be interrupted; the time limit is
    # checked right after it and before every column is typed.
    stop = checkpoint or (lambda: None)
    stop()
    _check_shape(frame.height, frame.width, limits)

    names = normalize_column_names(original_names)
    display_names = ["" if raw is None else str(raw) for raw in original_names]
    renamed = [
        (shown, name) for shown, name in zip(display_names, names, strict=True) if shown != name
    ]
    if renamed:
        warnings.append(
            ParseWarning(
                "COLUMNS_RENAMED",
                f"열 이름 {len(renamed)}개를 규칙에 맞게 바꿨습니다. "
                "원래 이름은 스키마에서 확인할 수 있습니다.",
            )
        )

    columns: list[ColumnInfo] = []
    series_list: list[pl.Series] = []
    for position, (series, name, shown) in enumerate(
        zip(frame.get_columns(), names, display_names, strict=True), start=1
    ):
        stop()
        if series.dtype == pl.String and text_inference != "none":
            series = infer_text_column(
                series,
                temporal_only=text_inference == "temporal",
                warnings=warnings,
                label=shown or name,
            )
        series, logical_type = _canonicalize(series, shown or name, warnings)
        series_list.append(series.alias(name))
        columns.append(
            ColumnInfo(
                name=name,
                original_name=shown,
                position=position,
                type=logical_type,
                null_count=series.null_count(),
            )
        )
    return ParsedTable(
        frame=pl.DataFrame(series_list), columns=columns, source=source, warnings=warnings
    )


# --- CSV --------------------------------------------------------------------


def decode_text(data: bytes, encoding: CsvEncoding) -> bytes:
    """Validate the declared encoding strictly and return UTF-8 bytes without a BOM."""
    if encoding == "utf-8":
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise _invalid(
                "UTF-8로 읽을 수 없는 파일입니다. 한글 Windows에서 만든 파일이라면 "
                "문자 인코딩을 CP949로 선택해 다시 시도해 주세요."
            ) from exc
        return data.removeprefix(_UTF8_BOM)
    try:
        return data.decode("cp949").encode("utf-8")
    except UnicodeDecodeError as exc:
        raise _invalid(
            "CP949로 읽을 수 없는 파일입니다. 문자 인코딩을 UTF-8로 선택해 다시 시도해 주세요."
        ) from exc


def detect_encoding(data: bytes) -> CsvEncoding | None:
    """The first of UTF-8 and CP949 that reads every byte of ``data``, else None.

    Text that is plain ASCII reads as both; UTF-8 comes first.
    """
    for encoding in SUPPORTED_ENCODINGS:
        try:
            decode_text(data, encoding)
        except AppError:
            continue
        return encoding
    return None


def detect_delimiter(utf8_data: bytes) -> str:
    """Pick the delimiter that occurs most often outside quotes in the header line.

    Ties are resolved in the fixed order comma, semicolon, tab, pipe.
    """
    first_line = utf8_data.split(b"\n", 1)[0].decode("utf-8", errors="replace")
    counts = dict.fromkeys(CSV_DELIMITERS, 0)
    in_quotes = False
    for char in first_line:
        if char == '"':
            in_quotes = not in_quotes
        elif not in_quotes and char in counts:
            counts[char] += 1
    return max(CSV_DELIMITERS, key=lambda delimiter: counts[delimiter])


def parse_csv(
    path: Path, *, encoding: CsvEncoding, limits: ParseLimits, checkpoint: Checkpoint | None = None
) -> ParsedTable:
    utf8_data = decode_text(path.read_bytes(), encoding)
    if not utf8_data.strip():
        raise _empty()
    delimiter = detect_delimiter(utf8_data)
    try:
        # Everything is read as text; the header row is taken as data so that
        # the original names (including duplicates and blanks) are preserved.
        raw = pl.read_csv(
            io.BytesIO(utf8_data),
            has_header=False,
            separator=delimiter,
            quote_char='"',
            infer_schema=False,
            truncate_ragged_lines=False,
            encoding="utf8",
        )
    except (pl.exceptions.PolarsError, ValueError) as exc:
        raise _invalid(
            "CSV 구조를 읽을 수 없습니다. 모든 행의 열 개수와 따옴표 짝을 확인해 주세요."
        ) from exc

    header = list(raw.row(0)) if raw.height else []
    return _finalize(
        raw.slice(1),
        header,
        source={"format": "csv", "encoding": encoding, "delimiter": delimiter},
        warnings=[],
        limits=limits,
        text_inference="all",
        checkpoint=checkpoint,
    )


# --- JSON / JSONL -----------------------------------------------------------


def parse_json(
    path: Path, *, lines: bool, limits: ParseLimits, checkpoint: Checkpoint | None = None
) -> ParsedTable:
    data = path.read_bytes().removeprefix(_UTF8_BOM)
    try:
        data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise _invalid("JSON 파일은 UTF-8이어야 합니다.") from exc
    if not data.strip():
        raise _empty()
    try:
        if lines:
            frame = pl.read_ndjson(io.BytesIO(data), infer_schema_length=None)
        else:
            frame = pl.read_json(io.BytesIO(data), infer_schema_length=None)
    except (pl.exceptions.PolarsError, ValueError) as exc:
        raise _invalid(
            "JSON 구조를 읽을 수 없습니다. JSON 파일은 객체 배열, "
            "JSONL 파일은 한 줄에 객체 하나여야 합니다."
        ) from exc
    return _finalize(
        frame,
        list(frame.columns),
        source={"format": "jsonl" if lines else "json", "encoding": "utf-8"},
        warnings=[],
        limits=limits,
        text_inference="temporal",
        checkpoint=checkpoint,
    )


# --- Parquet ----------------------------------------------------------------


def parse_parquet(
    path: Path, *, limits: ParseLimits, checkpoint: Checkpoint | None = None
) -> ParsedTable:
    try:
        # Shape and types are checked from the file footer before any data is read.
        schema = pl.read_parquet_schema(path)
        row_count = int(pl.scan_parquet(path).select(pl.len()).collect().item())
        _check_shape(row_count, len(schema), limits)
        for name, dtype in schema.items():
            if dtype.is_nested() or dtype in (pl.Binary, pl.Object, pl.Unknown):
                raise _invalid(
                    f"'{name}' 열은 지원하지 않는 자료형입니다. "
                    "목록·객체 같은 중첩 구조나 바이너리 값은 불러올 수 없습니다."
                )
        frame = pl.read_parquet(path)
    except (pl.exceptions.PolarsError, OSError, ValueError) as exc:
        raise _invalid(
            "Parquet 파일을 읽을 수 없습니다. 파일이 손상되었는지 확인해 주세요."
        ) from exc
    return _finalize(
        frame,
        list(frame.columns),
        source={"format": "parquet"},
        warnings=[],
        limits=limits,
        text_inference="none",
        checkpoint=checkpoint,
    )


# --- XLSX -------------------------------------------------------------------

_MAX_EXACT_FLOAT_INTEGER = 2**53
_MIDNIGHT = datetime.time(0, 0, 0)


def _reconcile_xlsx_columns(typed: pl.DataFrame, as_text: pl.DataFrame) -> pl.DataFrame:
    """Fix up the spreadsheet reader's typed columns without losing any cell.

    The reader types each column from its cells and turns cells that do not
    fit (for example the text ``N/A`` in a numeric column) into nulls. The
    same sheet read as text shows every cell, so:

    1. A typed column with more nulls than its text form lost values; the
       text form is used instead (the column becomes ``string``).
    2. Excel stores every number as a float. A float column whose values are
       all whole numbers (within the exactly representable range) becomes
       ``integer``.
    3. Excel stores dates as date-times. A datetime column whose values are
       all at midnight becomes ``date``.
    """
    if typed.shape != as_text.shape:
        return typed
    columns: list[pl.Series] = []
    for series, text in zip(typed.get_columns(), as_text.get_columns(), strict=True):
        present = series.drop_nulls()
        if series.null_count() > text.null_count():
            series = text.alias(series.name)
        elif series.dtype == pl.Float64 and present.len() > 0:
            whole = bool((present.is_finite() & (present == present.round(0))).all())
            if whole and bool((present.abs() <= _MAX_EXACT_FLOAT_INTEGER).all()):
                series = series.cast(pl.Int64)
        elif (
            isinstance(series.dtype, pl.Datetime)
            and present.len() > 0
            and bool((present.dt.time() == _MIDNIGHT).all())
        ):
            series = series.cast(pl.Date)
        columns.append(series)
    return pl.DataFrame(columns)


def xlsx_sheet_names(path: Path) -> list[str]:
    """The worksheet names of a workbook, in order. Only the workbook's index is read."""
    try:
        names = list(fastexcel.read_excel(path).sheet_names)
    except Exception as exc:  # fastexcel raises several unrelated error types
        raise _invalid("엑셀 파일을 읽을 수 없습니다. 파일이 손상되었는지 확인해 주세요.") from exc
    if not names:
        raise _empty("시트가 없는 엑셀 파일은 불러올 수 없습니다.")
    return names


def xlsx_sheet_index(names: list[str], sheet: str | None) -> int:
    """The 0-based position of ``sheet`` (the first sheet when None), or a 400."""
    if sheet is None:
        return 0
    if sheet not in names:
        raise _invalid(f"‘{sheet}’ 시트가 파일에 없습니다. 시트 목록을 다시 확인해 주세요.")
    return names.index(sheet)


def parse_xlsx(
    path: Path,
    *,
    limits: ParseLimits,
    sheet: str | None = None,
    checkpoint: Checkpoint | None = None,
) -> ParsedTable:
    """One worksheet of a workbook: ``sheet`` by name, or the first one."""
    warnings: list[ParseWarning] = []
    sheet_names = xlsx_sheet_names(path)
    index = xlsx_sheet_index(sheet_names, sheet)
    try:
        workbook = fastexcel.read_excel(path)
        # One worksheet. Cached cell values are read; formulas and macros are
        # never evaluated.
        header_sheet = workbook.load_sheet(index, header_row=None, n_rows=1, dtypes="string")
        header_frame = header_sheet.to_polars()
        header: list[object] = list(header_frame.row(0)) if header_frame.height else []
        typed = workbook.load_sheet(index, header_row=0, schema_sample_rows=None).to_polars()
        as_text = workbook.load_sheet(index, header_row=0, dtypes="string").to_polars()
    except AppError:
        raise
    except Exception as exc:  # fastexcel raises several unrelated error types
        raise _invalid("엑셀 파일을 읽을 수 없습니다. 파일이 손상되었는지 확인해 주세요.") from exc

    # Kept outside the handler above so a bug here is never reported as a bad file.
    frame = _reconcile_xlsx_columns(typed, as_text)
    if len(header) != frame.width:
        # Fall back to the reader's own names if the two passes disagree.
        header = list(frame.columns)
    if len(sheet_names) > 1:
        chosen = "첫 번째 시트만" if sheet is None else f"‘{sheet_names[index]}’ 시트를"
        warnings.append(
            ParseWarning(
                "OTHER_SHEETS_IGNORED",
                f"{chosen} 불러왔습니다. 나머지 시트 {len(sheet_names) - 1}개는 제외했습니다.",
            )
        )
    return _finalize(
        frame,
        header,
        source={"format": "xlsx", "sheet_index": index + 1, "sheet_name": sheet_names[index]},
        warnings=warnings,
        limits=limits,
        text_inference="none",
        checkpoint=checkpoint,
    )


# --- entry point ------------------------------------------------------------


def parse_file(
    path: Path,
    file_format: FileFormat,
    *,
    limits: ParseLimits,
    encoding: CsvEncoding = "utf-8",
    sheet: str | None = None,
    checkpoint: Checkpoint | None = None,
) -> ParsedTable:
    """Parse a stored upload into a normalized table.

    ``checkpoint`` is called after the file was read and before each column
    is typed; when it raises, parsing stops and the exception passes through.
    """
    if file_format is FileFormat.CSV:
        return parse_csv(path, encoding=encoding, limits=limits, checkpoint=checkpoint)
    if file_format is FileFormat.JSON:
        return parse_json(path, lines=False, limits=limits, checkpoint=checkpoint)
    if file_format is FileFormat.JSONL:
        return parse_json(path, lines=True, limits=limits, checkpoint=checkpoint)
    if file_format is FileFormat.PARQUET:
        return parse_parquet(path, limits=limits, checkpoint=checkpoint)
    return parse_xlsx(path, limits=limits, sheet=sheet, checkpoint=checkpoint)
