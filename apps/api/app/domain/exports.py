"""Export rules: file names and the CSV formula-injection policy (ADR-014).

A CSV file is often opened by a spreadsheet, which treats a cell that starts
with ``=``, ``+``, ``-`` or ``@`` (and, in some programs, a tab or a carriage
return) as a formula. Text cells that start with one of these characters, or
with their full-width forms, are written with a leading apostrophe so that a
spreadsheet shows them as text. Numbers, dates and other typed values are
never changed: only text can carry a formula. Parquet files are written as
they are, since no spreadsheet evaluates them.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Literal

import polars as pl

ExportFormat = Literal["csv", "parquet"]

#: Bump when the CSV policy or file layout changes; part of the reuse key.
EXPORT_POLICY_VERSION = 1

#: Characters that make a spreadsheet read a cell as a formula, also full width.
FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r", "＝", "＋", "－", "＠")
#: Same set as a Rust regular expression anchored at the start of the value.
FORMULA_PATTERN = "^[=+\\-@\\t\\r\\x{FF1D}\\x{FF0B}\\x{FF0D}\\x{FF20}]"
FORMULA_PREFIX = "'"

MEDIA_TYPES: dict[str, str] = {
    "csv": "text/csv; charset=utf-8",
    "parquet": "application/vnd.apache.parquet",
}

_UNSAFE_NAME = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]+')
_RESERVED = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{n}" for n in range(1, 10)),
    *(f"LPT{n}" for n in range(1, 10)),
}
MAX_NAME_LENGTH = 100


def needs_formula_guard(value: str) -> bool:
    return value.startswith(FORMULA_TRIGGERS)


def guard_text_columns(frame: pl.DataFrame) -> tuple[pl.DataFrame, int]:
    """Prefix text cells that would start a spreadsheet formula. Returns the count."""
    text_columns = [name for name, dtype in frame.schema.items() if dtype == pl.String]
    if not text_columns:
        return frame, 0
    flagged = frame.select(
        [pl.col(name).str.contains(FORMULA_PATTERN).fill_null(False) for name in text_columns]
    )
    count = int(sum(int(flagged[name].sum()) for name in text_columns))
    if count == 0:
        return frame, 0
    guarded = frame.with_columns(
        [
            pl.when(pl.col(name).str.contains(FORMULA_PATTERN))
            .then(pl.lit(FORMULA_PREFIX) + pl.col(name))
            .otherwise(pl.col(name))
            .alias(name)
            for name in text_columns
        ]
    )
    return guarded, count


def download_name(dataset_name: str, version_number: int, file_format: ExportFormat) -> str:
    """A safe file name for the download: ``<dataset>_v<n>.<ext>``.

    Only display metadata: the file is stored under a server-generated UUID.
    Characters Windows does not allow, control characters and path
    separators become ``_``; reserved device names get a ``_`` suffix.
    """
    base = unicodedata.normalize("NFC", dataset_name)
    base = _UNSAFE_NAME.sub("_", base).strip(" ._")[:MAX_NAME_LENGTH].strip(" ._")
    if not base:
        base = "dataset"
    if base.split(".")[0].upper() in _RESERVED:
        base = f"{base}_"
    return f"{base}_v{version_number}.{file_format}"
